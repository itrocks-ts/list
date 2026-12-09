import { Request }                  from '@itrocks/action-request'
import { Type }                     from '@itrocks/class-type'
import { Request as ServerRequest } from '@itrocks/request-response'
import { Response }                 from '@itrocks/request-response'
import { routeOf }                  from '@itrocks/route'
import { isColumnWidth }            from './column-widths'
import { resolveListPath }          from './property-path'

export { resolveListPath } from './property-path'

export type ListQueryState = { fields: Record<string, string>; syntax?: 'logical'; text: string }

export type ListState = {
	columns?:      string[]
	columnWidths?: Record<string, number>
	filter?:       Record<string, string>
	listQuery?:    ListQueryState
	sort?:         [string, boolean][]
}

export type ListSessionDependencies = {
	changed: (request: ServerRequest, type: Type) => void
	prepare: (request: Request) => Promise<Response | void>
}

const dependencies: ListSessionDependencies = {
	changed: () => {},
	prepare: async () => {}
}

export function listSessionDependsOn(overrides: Partial<ListSessionDependencies>): void
{
	Object.assign(dependencies, overrides)
}

export function listState(request: ServerRequest, type: Type): ListState
{
	const state = migrateListState(request.session.list?.[routeOf(type)] ?? {}, type)
	return structuredClone({
		columns: state.columns,
		...(state.columnWidths && Object.keys(state.columnWidths).length ? { columnWidths: state.columnWidths } : {}),
		filter:  state.filter,
		...(state.listQuery ? { listQuery: state.listQuery } : {}),
		sort:    state.sort
	})
}

export function migrateListState(state: ListState, type: Type): ListState
{
	const paths  = new Map<string, string | undefined>()
	const pathOf = (path: string) => {
		if (!paths.has(path)) {
			paths.set(path, resolveListPath(type, path))
		}
		return paths.get(path)
	}
	const migrateEntries = <V>(entries: [string, V][]): [string, V][] =>
	{
		const migrated = new Map<string, V>()
		for (const [path, value] of entries) {
			const name = pathOf(path)
			if (name === undefined) continue
			if ((path === name) || !migrated.has(name)) {
				migrated.set(name, value)
			}
		}
		return [...migrated]
	}
	const columns = state.columns?.flatMap(path => pathOf(path) ?? [])

	return {
		...state,
		...(columns && { columns: (columns.length || !state.columns?.length) ? [...new Set(columns)] : undefined }),
		...(state.columnWidths && { columnWidths: Object.fromEntries(migrateEntries(Object.entries(state.columnWidths))) }),
		...(state.filter       && { filter: Object.fromEntries(migrateEntries(Object.entries(state.filter))) }),
		...(state.listQuery?.fields && { listQuery: {
			...state.listQuery,
			fields: Object.fromEntries(migrateEntries(Object.entries(state.listQuery.fields)))
		} }),
		...(state.sort && { sort: migrateEntries(state.sort) })
	}
}

export function replaceListState(request: ServerRequest, type: Type, state?: ListState): void
{
	request.session.list ??= {}
	// Replacing the complete entry also removes filters belonging to hidden columns.
	request.session.list[routeOf(type)] = structuredClone(state ?? {})
}

export function prepareListSession(request: Request): Promise<Response | void>
{
	return dependencies.prepare(request)
}

export function listSessionChanged(request: ServerRequest, type: Type): void
{
	dependencies.changed(request, type)
}

export function comparableListState(state: ListState): string
{
	return JSON.stringify({
		columns: state.columns,
		columnWidths: Object.entries(state.columnWidths ?? {})
			.filter(([path, width]) => isColumnWidth(width) && (state.columns?.includes(path) ?? true))
			.sort(([left], [right]) => left.localeCompare(right)),
		filter:  Object.entries(state.filter ?? {})
			.filter(([, value]) => value !== '')
			.sort(([left], [right]) => left.localeCompare(right)),
		listQuery: state.listQuery || undefined,
		sort: state.sort
	})
}
