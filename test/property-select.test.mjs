import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const require = createRequire(import.meta.url)
const { City, Country, Invoice } = require('./fixtures/graph.cjs')
const { List, listDependsOn } = require('@itrocks/list')
const { ListColumn, representationFields, listRepresentationDependsOn } = require('@itrocks/list/projection')
const { listSessionDependsOn, listState, replaceListState } = require('@itrocks/list/session-state')
const { Columns, projectColumns } = require('../cjs/columns.js')
const { Filter } = require('../cjs/filter.js')
const { Sort } = require('../cjs/sort.js')
const { List: ListProperties } = require('@itrocks/list-properties')
const { Representative, representativeOf } = require('@itrocks/class-view')
const { storeOutput } = require('@itrocks/core-transformers')
const { initCollectionHtmlTransformers } = require('@itrocks/core-transformers')
const { Component } = require('@itrocks/composition')
const { MultipleOutput, multipleOutputOf } = require('@itrocks/list/multiple-output')
const { PropertySelect } = require('@itrocks/property-select')
const { CONTINUE, HTML, LIST, OUTPUT, setPropertyTransformer, setPropertyTypeTransformer } = require('@itrocks/transformer')
const storage = require('@itrocks/storage')
const original = storage.dataSource
ListProperties('number')(Invoice)
after(() => { storage.dataSource = original })
const request = (data = {}, session = {}) => ({ type: Invoice, request: { data, headers: {}, session } })

test('column widths follow their paths and are omitted when automatic or removed', async () => {
	const session = {}
	const list = new List()
	list.htmlResponse = (body, status) => ({ body, status })
	const run = (data, method = 'POST') => {
		const current = request(data, session)
		current.request.method = method
		return list.html(current)
	}
	const state = () => listState({ session }, Invoice)
	const savedView = { columns: ['number', 'city.country.name'], sort: [['number', true]] }
	replaceListState({ session }, Invoice, savedView)
	let changes = 0
	listSessionDependsOn({ changed: () => { changes ++ } })
	try {
		assert.deepEqual(state(), { ...savedView, filter: undefined })
		const resize = { resizeColumn: 'city.country.name', columnWidth: '180' }
		assert.equal((await run(resize, 'GET')).status, 405)
		assert.equal((await run(resize)).status, 204)
		assert.deepEqual(state().columnWidths, { 'city.country.name': 180 })
		assert.deepEqual(state().sort, savedView.sort)
		assert.equal(changes, 1)
		await run(resize)
		assert.equal(changes, 1)
		assert.equal((await run({ ...resize, columnWidth: '20px' })).status, 400)
		assert.equal((await run({ ...resize, resizeColumn: 'city' })).status, 400)
		list.canResizeColumns = () => false
		assert.equal((await run({ ...resize, columnWidth: '240' })).status, 403)
		list.canResizeColumns = () => true
		await run({ columns: 'city.country.name,number' })
		assert.equal(list.columns.properties[0].width, 180)
		await run({ ...resize, columnWidth: 'auto' })
		assert.equal(state().columnWidths, undefined)
		await run(resize)
		await run({ columns: 'number' })
		assert.equal(state().columnWidths, undefined)
		replaceListState({ session }, Invoice, savedView)
		await run({ columns: savedView.columns.join(',') })
		assert.ok(list.columns.properties.every(column => column.width === undefined))
	}
	finally { listSessionDependsOn({ changed: () => {} }) }
})

test('column labels translate every property in a nested path', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'list-column-labels-'))
	try {
		const file = join(directory, 'labels.csv')
		await writeFile(file, 'city;ville\ncountry;pays\nname;nom\n')
		const { trLoad, trWithLanguage } = require('@itrocks/translate')
		await trLoad(file, 'fr-list-column-test')
		const label = trWithLanguage('fr-list-column-test', () =>
			new ListColumn(Invoice, 'city.country.name').label)
		assert.equal(label, 'ville.pays.nom')
	}
	finally { await rm(directory, { recursive: true, force: true }) }
})

test('object and deep columns derive a finite representation closure through reflection', async () => {
	const column = new ListColumn(Invoice, 'city')
	assert.deepEqual(column.selection(), { path: 'city', objectFields: ['name', 'country.name'] })
	assert.deepEqual(new ListColumn(Invoice, 'city.country.name').selection(), 'city.country.name')
	assert.deepEqual(column.sortPaths(), ['city.name', 'city.country.name', 'city'])
	setPropertyTransformer(Invoice, 'city', HTML, OUTPUT, value => `${value.name} (${value.country.name})`)
	const country = Object.assign(Object.create(Country.prototype), { id: 3, name: 'FRANCE' })
	const city = Object.assign(Object.create(City.prototype), { country, id: 2, name: 'Paris' })
	assert.equal(await column.output({ kind: 'value', loadedFields: ['name', 'country.name'], value: city }),
		'Paris (FRANCE)')
	await assert.rejects(column.output({ kind: 'value', loadedFields: ['name'], value: city }),
		error => error.code === 'unsupported-selection')
	assert.equal(await column.output({ kind: 'absent', at: 'city' }), '')
	assert.match(await new ListColumn(Invoice, 'number').output({ kind: 'unloaded', reason: 'ignored' }), /Unavailable/)
	setPropertyTransformer(Invoice, 'city', HTML, OUTPUT, storeOutput)
})

test('list cells prefer list rendering and fall back to output', async () => {
	setPropertyTransformer(Invoice, 'number', HTML, OUTPUT, value => `detail: ${value}`)
	setPropertyTransformer(Invoice, 'number', HTML, LIST, value => value === '1' ? 'compact' : CONTINUE, true)
	try {
		const column = new ListColumn(Invoice, 'number')
		assert.equal(await column.output({ kind: 'value', value: '1' }), 'compact')
		assert.equal(await column.output({ kind: 'value', value: '2' }), 'detail: 2')
	}
	finally {
		setPropertyTransformer(Invoice, 'number', HTML, LIST, false)
		setPropertyTransformer(Invoice, 'number', HTML, OUTPUT, false)
	}
})

test('a custom list transformer for an object uses the declared projection', async () => {
	setPropertyTransformer(Invoice, 'city', HTML, LIST, value => value.name)
	try {
		assert.equal(new ListColumn(Invoice, 'city').fullObject, true)
		listRepresentationDependsOn({ fields: () => ['name'] })
		const column = new ListColumn(Invoice, 'city')
		assert.deepEqual(column.selection(), { path: 'city', objectFields: ['name'] })
		assert.equal(await column.output({ kind: 'value', loadedFields: ['name'], value: { name: 'Paris' } }), 'Paris')
	}
	finally {
		listRepresentationDependsOn({ fields: undefined })
		setPropertyTransformer(Invoice, 'city', HTML, LIST, false)
	}
})

test('plural, cyclic and undeclared custom representation closures fail before projection', () => {
	assert.throws(() => new ListColumn(Invoice, 'cities.name'), error => error.code === 'multiple-values')
	listRepresentationDependsOn({ fields: () => ['parent'] })
	assert.throws(() => representationFields(City), error => error.code === 'unsupported-selection')
	listRepresentationDependsOn({ fields: () => { throw new Error('Undeclared custom representative fields') } })
	assert.throws(() => new ListColumn(Invoice, 'city'), /Undeclared/)
	listRepresentationDependsOn({ fields: undefined })
})

test('component columns show up to eight values and count from nine', async () => {
	const representative = representativeOf(City)
	Representative('name')(City)
	initCollectionHtmlTransformers({
		representativeValueOf: async value => value.name,
		propertyOutput: async (object, property) => String(object[property] ?? '')
	})
	const column = new ListColumn(Invoice, 'cities')
	assert.equal(column.multiple, true)
	assert.equal(column.sortable, false)
	const sortable = new Columns()
	sortable.unshift(column)
	const sort = new Sort(sortable)
	sort.getParams({ data: { sort: 'cities' } }, Invoice)
	assert.deepEqual(sort.sortOption().properties, [])
	const cities = [Object.assign(new City(), { name: 'Paris' }), Object.assign(new City(), { name: 'Lyon' })]
	assert.equal(multipleOutputOf(Invoice, 'cities'), 'commas')
	assert.equal(await column.output({ kind: 'value', value: cities }), 'Lyon, Paris')
	Component()(Invoice.prototype, 'cities')
	assert.equal(multipleOutputOf(Invoice, 'cities'), 'commas')
	assert.equal(await column.output({ kind: 'value', value: cities }), 'Lyon, Paris')
	assert.equal(await column.output({ kind: 'value', value: [] }), '')
	const eight = Array.from({ length: 8 }, (_, index) => Object.assign(new City(), { name: `City ${index}` }))
	assert.equal(await column.output({ kind: 'value', value: eight }),
		Array.from({ length: 8 }, (_, index) => `City ${index}`).join(', '))
	assert.equal(await column.output({ kind: 'value', value: [...eight, new City()] }), '9 cities')
	Component(false)(Invoice.prototype, 'cities')
	MultipleOutput('lines')(Invoice.prototype, 'cities')
	assert.equal(multipleOutputOf(Invoice, 'cities'), 'lines')
	assert.equal(await column.output({ kind: 'value', value: cities }),
		'<ul><li>Lyon</li><li>Paris</li></ul>')
	Component()(Invoice.prototype, 'cities')
	assert.equal(await column.output({ kind: 'value', value: cities }), 'Lyon, Paris')
	assert.equal(await column.output({ kind: 'value', value: [...eight, new City()] }), '9 cities')
	MultipleOutput('commas')(Invoice.prototype, 'cities')
	assert.equal(multipleOutputOf(Invoice, 'cities'), 'commas')
	assert.equal(await column.output({ kind: 'value', value: cities }), 'Lyon, Paris')
	Component(false)(Invoice.prototype, 'cities')
	Representative(...representative)(City)
})

test('plural cells use the visible projected ids and keep singular columns in place', async () => {
	const calls = []
	storage.dataSource = () => ({
		select: async (_type, selections) => {
			calls.push(selections)
			return { rootType: Invoice, columns: [{ path: 'number', kind: 'scalar' }], rows: [
				{ rootId: 2, cells: [{ kind: 'value', value: 'INV-2' }] },
				{ rootId: 1, cells: [{ kind: 'value', value: 'INV-1' }] }
			] }
		},
		search: async (_type, _search, options) => {
			assert.deepEqual(options[0].ids, [2, 1])
			return [{ id: 1, cities: [{ name: 'Paris' }] }, { id: 2, cities: [{ name: 'Lyon' }] }]
		}
	})
	const columns = [new ListColumn(Invoice, 'cities'), new ListColumn(Invoice, 'number')]
	const result = await projectColumns(Invoice, columns, {}, [])
	assert.deepEqual(calls, [['number']])
	assert.deepEqual(result.rows.map(row => row.cells.map(cell => cell.value)), [
		[[{ name: 'Lyon' }], 'INV-2'], [[{ name: 'Paris' }], 'INV-1']
	])
})

test('empty feeds retain collection columns without loading their values', async () => {
	const calls = []
	storage.dataSource = () => ({
		select: async (type, selections, search, options) => {
			calls.push({ options, search })
			return { rootType: type, columns: selections.map(selection => ({
				kind: typeof selection === 'string' ? 'scalar' : 'object',
				path: typeof selection === 'string' ? selection : selection.path
			})), rows: [] }
		},
		search: async () => assert.fail('Empty feeds must not load collection values')
	})
	Component()(City.prototype, 'children')
	require('@itrocks/composition').Composite()(City.prototype, 'parent')
	for (const paths of ['number', 'cities,number', 'cities', 'city.children.name,number']) {
		const session = {}
		const configured = new List()
		configured.htmlResponse = (body, status) => ({ body, status })
		await configured.html(request({ columns: paths }, session))
		for (const offset of ['72', '100']) {
			const list = new List()
			list.htmlTemplateResponse = (data, _request, template) => ({ data, template })
			const response = await list.html(request({ offset }, session), { active: true })
			assert.deepEqual(response.data.objects, [])
			assert.ok(response.template.endsWith('/feed.html'))
			assert.deepEqual({ ...calls.at(-1).search }, { active: true })
			assert.equal(calls.at(-1).options.find(option => option instanceof storage.Limit).offset, +offset)
		}
	}
	assert.equal(calls.length, 8, 'Each empty feed should execute only its root query')
})

test('property selector admits and sends a direct plural object column', async () => {
	storage.dataSource = () => ({
		select: async () => ({ rootType: Invoice, columns: [], rows: [{ rootId: 1, cells: [] }] }),
		search: async () => [{ id: 1, cities: [Object.assign(new City(), { name: 'Paris' })] }]
	})
	const list = new List()
	list.jsonResponse = (body, status = 200) => ({ body, status })
	const admitted = await list.html(request({ column: 'cities', validate: '1' }))
	assert.equal(admitted.status, 200)
	assert.equal(admitted.body.sortable, false)
	const selected = []
	const selector = new PropertySelect({
		root: 'invoice',
		metadata: {
			context: async () => ({ label: 'Invoice', path: '', type: 'Invoice', properties: [
				{ kind: 'relation', label: 'Cities', name: 'cities', order: 0, path: 'cities',
					relation: { cardinality: 'one-to-many', id: 'Invoice.cities' }, target: 'City' }
			] }),
			resolve: async () => ({ kind: 'relation', label: 'Cities', name: 'cities', order: 0, path: 'cities',
				relation: { cardinality: 'one-to-many', id: 'Invoice.cities' }, target: 'City' })
		},
		consumer: { select: async intent => {
			selected.push(intent.path)
			const response = await list.html(request({ column: intent.path, rowIds: '1' }))
			assert.equal(response.status, 200)
			assert.deepEqual(response.body.rows, [{ html: 'Paris', id: 1 }])
			return { id: intent.id, path: intent.path, status: 'added' }
		} }
	})
	const errors = []
	selector.subscribe(event => { if (event.type === 'error') errors.push(event.error) })
	await selector.mount()
	const outcome = await selector.select('cities')
	assert.deepEqual(errors, [])
	assert.equal(outcome.status, 'added')
	assert.deepEqual(selected, ['cities'])
	selector.dispose()
})

test('path columns persist, filter both form trees and query keys, and expand representative ordering', () => {
	const columns = new Columns()
	columns.getParams({ data: { columns: 'number,city,city.country.name' } }, Invoice)
	const restored = new Columns()
	restored.unserialize(columns.serialize(), Invoice)
	assert.deepEqual(restored.serialize(), ['number', 'city', 'city.country.name'])
	const filter = new Filter(restored)
	filter.getParams({ data: { search: { city: { country: { name: 'France' } } } } })
	assert.equal(filter.search['city.country.name'], 'France')
	filter.getParams({ data: { search: { city: '', 'city%2Ecountry%2Ename': 'UK' } } })
	assert.equal(filter.search['city.country.name'], 'UK')
	const sort = new Sort(restored)
	sort.getParams({ data: { sort: 'city' } }, Invoice)
	assert.deepEqual(sort.sortOption().properties.map(String).slice(0, 3), ['city.name', 'city.country.name', 'city'])
	filter.getParams({ data: { reset: 'reset' } })
	assert.equal(filter.search['city.country.name'], '')
})

test('visible row projection intersects mandatory scope and preserves full JSON entities', async () => {
	const calls = []
	storage.dataSource = () => ({
		select: async (type, columns, search, options) => {
			calls.push({ columns, options, search, type })
			return { columns: [{ kind: 'scalar', path: 'number' }], rootType: type,
				rows: [{ cells: [{ kind: 'value', value: 'INV-1' }], rootId: 1 }] }
		},
		search: async () => [{ id: 1, active: true, number: 'INV-1', city: { id: 2 } }],
		count: async () => assert.fail('Column requests must not count')
	})
	const list = new List()
	list.jsonResponse = (body, status = 200) => ({ body, status })
	const session = {}
	const response = await list.html(request({ column: 'number', columns: 'number', rowIds: '1,2' }, session), { active: true })
	assert.deepEqual(session.list[require('@itrocks/route').routeOf(Invoice)].columns, ['number'])
	assert.equal(response.status, 200)
	assert.deepEqual(response.body.rows, [{ html: 'INV-1', id: 1 }])
	assert.deepEqual(calls[0].columns, ['number'])
	assert.deepEqual({ ...calls[0].search }, { active: true })
	assert.ok(calls[0].options[0] instanceof storage.Identifiers)
	assert.deepEqual(calls[0].options[0].ids, ['1', '2'])
	assert.deepEqual((await list.json(request())).body, [{ id: 1, active: true, number: 'INV-1', city: { id: 2 } }])
	const refused = await new List().html(request({ column: 'cities.name', rowIds: '1' }))
	assert.equal(refused.statusCode, 400)
	assert.match(refused.body, /multiple values/)
	assert.equal(calls.length, 1)
})

test('access denial is checked before projection and object-field authorisation is explicit', async () => {
	storage.dataSource = () => ({ select: () => assert.fail('Denied data cannot be queried') })
	listDependsOn({ access: async () => ({ authorise: async () => { throw new Error('forbidden') } }) })
	await assert.rejects(new List().html(request()), /forbidden/)
	const authorised = []
	listDependsOn({ access: async () => ({ authorise: async path => { authorised.push(path) } }) })
	const list = new List()
	await list.html(request({ columns: 'city' }))
	assert.deepEqual(authorised, ['city', 'city.name', 'city.country.name'])
	listDependsOn({ access: async () => ({ authorise: async () => {} }) })
})

test('default route resolves List after adding public dependency hooks', () => {
	assert.equal(require('@itrocks/route').resolveDestination('@itrocks/list'), require('@itrocks/list').List)
})

test('custom object transformers are admitted and may declare projected fields', async () => {
	let queries = 0
	storage.dataSource = () => ({ select: () => { queries ++; assert.fail('No undeclared projection') } })
	const custom = value => value.postcode
	setPropertyTransformer(Invoice, 'city', HTML, OUTPUT, custom)
	const list = new List()
	list.jsonResponse = (body, status = 200) => ({ body, status })
	const response = await list.html(request({ column: 'city', validate: '1' }))
	assert.equal(response.status, 200)
	assert.equal(new ListColumn(Invoice, 'city').fullObject, true)
	assert.equal(queries, 0)
	listRepresentationDependsOn({ fields: type => type === City ? ['postcode'] : representativeOf(type).map(String) })
	assert.deepEqual(new ListColumn(Invoice, 'city').fields, ['postcode'])
	listRepresentationDependsOn({ fields: undefined })
	setPropertyTransformer(Invoice, 'city', HTML, OUTPUT, storeOutput)
	setPropertyTransformer(City, 'country', HTML, OUTPUT, custom)
	assert.equal(new ListColumn(Invoice, 'city').fullObject, true)
	setPropertyTransformer(City, 'country', HTML, OUTPUT, storeOutput)
	setPropertyTypeTransformer(City, HTML, OUTPUT, custom)
	assert.equal(new ListColumn(Invoice, 'cityOther').fullObject, true)
	setPropertyTypeTransformer(City, HTML, OUTPUT, storeOutput)
})

test('external admission validates representation and authorisation without loading rows', async () => {
	storage.dataSource = () => ({
		select: () => assert.fail('Admission must not query values'),
		count: () => assert.fail('Admission must not count')
	})
	const authorised = []
	listDependsOn({ access: async () => ({ authorise: async path => { authorised.push(path) } }) })
	try {
		const list = new List()
		list.jsonResponse = (body, status = 200) => ({ body, status })
		const response = await list.html(request({ column: 'city', validate: '1' }))
		assert.equal(response.status, 200)
		assert.equal(response.body.path, 'city')
		assert.equal(response.body.rows, undefined)
		assert.ok(['city', 'city.name', 'city.country.name'].every(path => authorised.includes(path)))
		const refused = await list.html(request({ column: 'cities.name', validate: '1' }))
		assert.equal(refused.status, 400)
		assert.match(refused.body.error, /multiple values/)
	}
	finally { listDependsOn({ access: async () => ({ authorise: async () => {} }) }) }
})

test('batch columns project all requested fields once and save the final configuration', async () => {
	const queries = []
	storage.dataSource = () => ({ select: async (_type, selections, search, options) => {
		queries.push({ selections, search, options })
		return { rootType: Invoice, columns: selections.map(path => ({ path, kind: 'scalar' })), rows: [
			{ rootId: 1, cells: [{ kind: 'value', value: 'INV-1' }, { kind: 'value', value: 'Paris' }] }
		] }
	} })
	const session = {}
	const list = new List()
	list.jsonResponse = (body, status = 200) => ({ body, status })
	const response = await list.html(request({ columns: 'number,city.name',
		loadColumns: 'number,city.name', rowIds: '1,2' }, session), { active: true })
	assert.equal(response.status, 200)
	assert.equal(queries.length, 1)
	assert.deepEqual(queries[0].selections, ['number', 'city.name'])
	assert.deepEqual(queries[0].options[0].ids, ['1', '2'])
	assert.equal(queries[0].search.active, true)
	assert.deepEqual(response.body.columns.map(column => column.rows), [
		[{ html: 'INV-1', id: 1 }], [{ html: 'Paris', id: 1 }]
	])
	const removed = new List()
	removed.jsonResponse = list.jsonResponse
	assert.deepEqual((await removed.html(request({ columns: 'number', loadColumns: '', rowIds: '1' }, session))).body,
		{ columns: [] })
	assert.equal(queries.length, 1, 'Batch removal must not read records')
	assert.deepEqual(session.list[require('@itrocks/route').routeOf(Invoice)].columns, ['number'])
	storage.dataSource = () => ({ select: async () => { throw new Error('Database unavailable') } })
	const failing = new List()
	failing.jsonResponse = list.jsonResponse
	assert.equal((await failing.html(request({ columns: 'number,city.name',
		loadColumns: 'city.name', rowIds: '1' }, session))).status, 400)
	assert.deepEqual(session.list[require('@itrocks/route').routeOf(Invoice)].columns, ['number'],
		'A failed projection must preserve the saved columns')
})

test('nested component columns share their singular parent identity and one component query', async () => {
	const { Composite } = require('@itrocks/composition')
	Component()(City.prototype, 'children')
	Composite()(City.prototype, 'parent')
	const calls = []
	storage.dataSource = () => ({ select: async (type, selections, search) => {
		calls.push({ type, selections, search })
		return { rootType: type, columns: selections.map(selection => ({
			kind: typeof selection === 'string' ? 'scalar' : 'object',
			path: typeof selection === 'string' ? selection : selection.path
		})), rows: type === Invoice
			? [{ rootId: 1, cells: [{ kind: 'value', value: { id: 7 } }] },
				{ rootId: 2, cells: [{ kind: 'absent', at: 'city' }] }]
			: [{ rootId: 9, cells: [{ kind: 'value', value: { id: 7 } },
				{ kind: 'value', value: 'Paris' }, { kind: 'value', value: '75001' }] }] }
	} })
	const columns = ['city.children.name', 'city.children.postcode'].map(path => new ListColumn(Invoice, path))
	const result = await projectColumns(Invoice, columns, {}, [])
	assert.equal(calls.length, 2)
	assert.deepEqual(calls[0].selections, [{ path: 'city', objectFields: [] }])
	assert.deepEqual(calls[1].search, { parent: [7] })
	assert.deepEqual(await Promise.all(columns.map((column, index) => column.output(result.rows[0].cells[index]))),
		['Paris', '75001'])
	assert.deepEqual(result.rows[1].cells.map(cell => cell.value), [[], []])
})

test('a column view receives the full path bound to the source object and its class', async () => {
	const city    = Object.assign(new City, { country: Object.assign(new Country, { name: 'France' }) })
	const invoice = Object.assign(new Invoice, { city, id: 41, number: '2026-041' })
	const calls   = []
	const session = {}
	replaceListState({ session }, Invoice, { columns: ['city.country.name'] })
	storage.dataSource = () => ({
		count: async () => 1,
		search: async (type, criteria, options) => {
			calls.push({ criteria, options, type })
			return [invoice]
		},
		select: async (rootType, paths) => ({
			columns: paths.map(path => ({ kind: 'scalar', path })),
			rootType,
			rows: [{ cells: [{ kind: 'value', value: 'France' }], rootId: 41 }]
		})
	})
	const authorised = []
	listDependsOn({
		access: async () => ({ authorise: async path => { authorised.push(path) } }),
		columnsView: () => ({
			objectFields: () => ['number'],
			async output(column, cell, property) {
				assert.equal(column.name, 'city.country.name')
				assert.deepEqual(property.path, ['city', 'country', 'name'])
				assert.equal(property.rootClass.type, Invoice)
				assert.equal(property.rootClass.object, invoice)
				assert.equal(property.object, city.country)
				return `${property.rootClass.object.number}: ${cell.value}`
			}
		})
	})
	try {
		const list = new List()
		list.htmlTemplateResponse = content => content
		const response = await list.html({ ...request({}, session), action: 'list', ids: [], route: '/invoice' })
		assert.equal(response.objects[0].properties[0].outputOptionalContainer, '2026-041: France')
		assert.equal(calls.length, 1)
		assert.deepEqual(calls[0].options[0].ids, [41])
		assert.ok(authorised.includes('number'))
	}
	finally {
		listDependsOn({ access: async () => ({ authorise: async () => {} }), columnsView: undefined })
	}
})

test('custom object transformers receive full entities loaded once for all visible references', async () => {
	const { Transform } = require('@itrocks/transformer')
	const calls = []
	const selected = []
	const city = Object.assign(new City(), { id: 2, name: 'Paris', postcode: '75000' })
	const other = Object.assign(new City(), { id: 3, name: 'Lyon', postcode: '69000' })
	const render = (value, target, property) => {
		assert.ok(value instanceof City)
		assert.equal(target, Invoice)
		assert.ok(['city', 'cityOther'].includes(property))
		return value.name + ' ' + value.postcode
	}
	Transform(HTML, LIST, render)(Invoice.prototype, 'city')
	Transform(HTML, LIST, render)(Invoice.prototype, 'cityOther')
	const criteria = { active: true }
	const options = [new storage.Identifiers([11, 12, 13])]
	storage.dataSource = () => ({
		readMultiple: async (type, ids) => {
			calls.push({ type, ids })
			return [other, city]
		},
		select: async (type, paths, search, receivedOptions) => {
			selected.push({ type, paths, search, options: receivedOptions })
			return { rootType: Invoice, columns: paths.map(selection => ({
				path: typeof selection === 'string' ? selection : selection.path,
				kind: typeof selection === 'string' ? 'scalar' : 'object'
			})), rows: [
				{ rootId: 11, cells: [
					{ kind: 'value', value: { id: 2 } }, { kind: 'value', value: { id: 3 } },
					{ kind: 'value', value: 'INV-11' }
				] },
				{ rootId: 12, cells: [
					{ kind: 'value', value: { id: '2' } }, { kind: 'absent', at: 'cityOther' },
					{ kind: 'value', value: 'INV-12' }
				] },
				{ rootId: 13, cells: [
					{ kind: 'value', value: { id: 404 } }, { kind: 'unloaded', reason: 'ignored' },
					{ kind: 'value', value: 'INV-13' }
				] }
			] }
		}
	})
	try {
		const columns = ['city', 'cityOther', 'number'].map(path => new ListColumn(Invoice, path))
		const result = await projectColumns(Invoice, columns, criteria, options)
		assert.deepEqual(selected, [{
			type: Invoice, search: criteria, options,
			paths: [{ path: 'city', objectFields: [] }, { path: 'cityOther', objectFields: [] }, 'number']
		}])
		assert.deepEqual(calls, [{ type: City, ids: ['2', 3, 404] }])
		assert.equal(result.rows[0].cells[0].value, city)
		assert.equal(result.rows[1].cells[0].value, city)
		assert.equal(await columns[0].output(result.rows[0].cells[0]), 'Paris 75000')
		assert.equal(await columns[1].output(result.rows[0].cells[1]), 'Lyon 69000')
		assert.equal(await columns[1].output(result.rows[1].cells[1]), '')
		assert.equal(await columns[0].output(result.rows[2].cells[0]), '')
		assert.match(await columns[1].output(result.rows[2].cells[1]), /Unavailable/)
		assert.equal(result.rows[0].cells[2].value, 'INV-11')
		assert.equal(calls.length, 1, 'Rendering cells must not read entities again')
	}
	finally {
		setPropertyTransformer(Invoice, 'city', HTML, LIST, false)
		setPropertyTransformer(Invoice, 'cityOther', HTML, LIST, false)
	}
})

test('custom object loads authorise every field before reading data', async () => {
	setPropertyTransformer(Invoice, 'city', HTML, LIST, value => value.postcode)
	storage.dataSource = () => ({
		select: () => assert.fail('Denied columns must not be projected'),
		readMultiple: () => assert.fail('Denied objects must not be loaded')
	})
	const authorised = []
	listDependsOn({ access: async () => ({ authorise: async path => {
		authorised.push(path)
		if (path === 'city.postcode') throw new Error('Forbidden postcode')
	} }) })
	try {
		const list = new List()
		list.jsonResponse = (body, status = 200) => ({ body, status })
		const response = await list.html(request({ column: 'city', rowIds: '1' }))
		assert.equal(response.status, 400)
		assert.match(response.body.error, /Forbidden postcode/)
		assert.ok(authorised.includes('city.postcode'))
	}
	finally {
		listDependsOn({ access: async () => ({ authorise: async () => {} }) })
		setPropertyTransformer(Invoice, 'city', HTML, LIST, false)
	}
})

test('empty and absent custom object projections do not load entities', async () => {
	setPropertyTransformer(Invoice, 'city', HTML, LIST, value => value.name)
	let rows = []
	storage.dataSource = () => ({
		readMultiple: () => assert.fail('No object identity to load'),
		select: async () => ({ rootType: Invoice, columns: [{ path: 'city', kind: 'object' }], rows })
	})
	try {
		const column = new ListColumn(Invoice, 'city')
		assert.deepEqual((await projectColumns(Invoice, [column], {}, [])).rows, [])
		rows = [{ rootId: 1, cells: [{ kind: 'absent', at: 'city' }] }]
		const result = await projectColumns(Invoice, [column], {}, [])
		assert.equal(await column.output(result.rows[0].cells[0]), '')
	}
	finally { setPropertyTransformer(Invoice, 'city', HTML, LIST, false) }
})

test('custom object transformers in component columns use batched referenced entities', async () => {
	const { Composite } = require('@itrocks/composition')
	Component()(City.prototype, 'children')
	Composite()(City.prototype, 'parent')
	setPropertyTransformer(City, 'country', HTML, LIST, value => value.name)
	const country = Object.assign(new Country(), { id: 3, name: 'France' })
	const reads = []
	storage.dataSource = () => ({
		readMultiple: async (type, ids) => {
			reads.push({ type, ids })
			return [country]
		},
		select: async (type, selections) => ({
			rootType: type,
			columns: selections.map(selection => ({ path: selection.path, kind: 'object' })),
			rows: (type === Invoice)
				? [{ rootId: 1, cells: [{ kind: 'value', value: { id: 7 } }] }]
				: [
					{ rootId: 8, cells: [
						{ kind: 'value', value: { id: 7 } }, { kind: 'value', value: { id: 3 } }
					] },
					{ rootId: 9, cells: [
						{ kind: 'value', value: { id: 7 } }, { kind: 'value', value: { id: 3 } }
					] }
				]
		})
	})
	try {
		const column = new ListColumn(Invoice, 'city.children.country')
		const result = await projectColumns(Invoice, [column], {}, [])
		assert.deepEqual(reads, [{ type: Country, ids: [3] }])
		assert.equal(await column.output(result.rows[0].cells[0]), 'France, France')
	}
	finally { setPropertyTransformer(City, 'country', HTML, LIST, false) }
})
