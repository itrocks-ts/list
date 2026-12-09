import assert            from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test }          from 'node:test'

const require = createRequire(import.meta.url)
const { City, Invoice } = require('./fixtures/graph.cjs')
const { FormerName } = require('@itrocks/former-name')
const { Route, routeOf } = require('@itrocks/route')
const { Columns } = require('../cjs/columns.js')
const { ColumnWidths } = require('../cjs/column-widths.js')
const { Filter } = require('../cjs/filter.js')
const { Sort } = require('../cjs/sort.js')
const { load, save } = require('../cjs/persist.js')
const { listSessionDependsOn, listState, replaceListState } = require('@itrocks/list/session-state')

class Movie {}
Route('/session-state-movie')(Movie)
const initial = { columns: ['title'], filter: { hidden: 'saved', title: 'Alien' }, sort: [['title', false]] }

FormerName('town')(Invoice.prototype, 'city')
FormerName('zip')(City.prototype, 'postcode')

test('former column paths migrate across list settings and missing sorts are discarded on save', () => {
	const request = { data: {}, session: {} }
	const columns = new Columns()
	const list = { columns, columnWidths: new ColumnWidths(columns), filter: new Filter(columns), sort: new Sort(columns) }
	const stored = {
		columns: ['missing', 'town.zip', 'number', 'city.postcode'],
		columnWidths: { missing: 100, 'town.zip': 160 },
		filter: { missing: 'obsolete', 'town.zip': 'old', 'city.postcode': '3000', number: '' },
		sort: [['missing', true], ['town.zip', true], ['number', false], ['city.postcode', false]]
	}
	const expected = {
		columns: ['city.postcode', 'number'],
		columnWidths: { 'city.postcode': 160 },
		filter: { 'city.postcode': '3000', number: '' },
		sort: [['city.postcode', false], ['number', false]]
	}
	let changes = 0
	listSessionDependsOn({ changed: () => { changes ++ } })
	try {
		replaceListState(request, Invoice, stored)
		assert.deepEqual(listState(request, Invoice), expected)
		load(list, request, Invoice)
		list.columnWidths.getParams(request)
		list.sort.getParams(request, Invoice)
		assert.equal(columns.properties[0].width, 160)
		assert.deepEqual(list.sort.sortOption().properties, ['city.postcode', 'number'])
		save(list, request, Invoice)
		assert.deepEqual(request.session.list[routeOf(Invoice)], expected)
		assert.equal(changes, 0)
	}
	finally {
		listSessionDependsOn({ changed: () => {} })
	}
})

test('a stale sort request uses the renamed path or leaves the current order intact', () => {
	const sort = new Sort(new Columns())
	sort.unserialize([['number', false]])
	sort.getParams({ data: { sort: 'missing' } }, Invoice)
	assert.deepEqual(sort.serialize(), [['number', false]])
	sort.getParams({ data: { sort: 'town.zip', reverse: '' } }, Invoice)
	assert.deepEqual(sort.serialize(), [['city.postcode', true], ['number', false]])
})

test('the list uses default columns when all saved columns were removed', () => {
	const request = { session: {} }
	replaceListState(request, Invoice, { columns: ['missing'] })
	assert.equal(listState(request, Invoice).columns, undefined)
	replaceListState(request, Invoice, { columns: [] })
	assert.deepEqual(listState(request, Invoice).columns, [])
})

test('the session port copies only persistent settings and replaces or resets the entire state', () => {
	const request = { session: {} }
	replaceListState(request, Movie, initial)
	request.session.list['/session-state-movie'].feed = { offset: 100 }
	const state = listState(request, Movie)
	assert.deepEqual(state, initial)
	state.columns.push('year')
	assert.deepEqual(listState(request, Movie).columns, ['title'])
	replaceListState(request, Movie, { columns: [] })
	assert.deepEqual(listState(request, Movie).columns, [])
	assert.equal(listState(request, Movie).filter, undefined)
	replaceListState(request, Movie)
	assert.deepEqual(request.session.list['/session-state-movie'], {})
})

test('filter mutations notify after applying changes without mutating the restored session object', () => {
	const request = { data: { search: { title: 'Blade Runner' } }, session: {} }
	replaceListState(request, Movie, initial)
	const list = { filter: new Filter({ map: callback => [callback({ name: 'title' })] }) }
	let changes = 0
	listSessionDependsOn({ changed: () => { changes ++ } })
	load(list, request, Movie)
	list.filter.getParams(request)
	assert.equal(listState(request, Movie).filter.title, 'Alien')
	save({ ...list, columns: { ignored: true } }, request, Movie)
	assert.equal(changes, 1)
	listSessionDependsOn({ changed: () => {} })
})
