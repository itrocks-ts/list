import { Type }                  from '@itrocks/class-type'
import { ListReflectClass }      from '@itrocks/list-properties'
import { visibilityOf }          from '@itrocks/property-view'
import { resolvePropertyPath }   from '@itrocks/reflect-path'
import { Request }               from '@itrocks/request-response'
import { dataSource }            from '@itrocks/storage'
import type { Identifier }       from '@itrocks/storage'
import { Identifiers }           from '@itrocks/storage'
import { isIdentifier }          from '@itrocks/storage'
import { Option }                from '@itrocks/storage'
import { ProjectionCell }        from '@itrocks/storage'
import { ProjectionResult }      from '@itrocks/storage'
import { SearchType }            from '@itrocks/storage'
import { Selection }             from '@itrocks/storage'
import { SelectionError }        from '@itrocks/storage'
import { Sort }                  from '@itrocks/storage'
import { HTML, LIST }            from '@itrocks/transformer'
import type { ListAccess }       from './access'
import type { ListColumnOutput } from './access'
import type { ListColumnsView }  from './access'
import { Parameter }             from './parameter'
import { ListColumn }            from './projection'

type ColumnObject = (column: ListColumn, id: Identifier) => object | undefined

export class Columns<T extends object> extends Parameter implements Iterable<ListColumn>
{

	private configured = false
	properties: ListColumn[] = [];

	[Symbol.iterator]()
	{
		return this.properties[Symbol.iterator]()
	}

	getParams(request: Request, type: Type<T>)
	{
		const data = request.data.columns
		if (data !== undefined) {
			const names = (Array.isArray(data) ? data : [data]).flatMap(
				property => (typeof property === 'string') ? (property ? property.split(',') : []) : property
			)
			if (names.every((name): name is string => typeof name === 'string') && new Set(names).size === names.length) {
				try {
					const properties = names.map(name => new ListColumn(type, name))
					this.properties  = properties
					this.configured  = true
				}
				catch {
					/* Invalid saved requests preserve the previous configuration. */
				}
			}
		}
		if (!this.configured && !this.length) {
			this.properties = new ListReflectClass(type)
				.listProperties()
				.filter(property => visibilityOf(type, property.name, HTML, LIST) !== 'invisible')
				.map(property => new ListColumn(type, String(property.name)))
		}
		this.configured = true
	}

	get length()
	{
		return this.properties.length
	}

	map<R>(callback: (value: ListColumn) => R): R[]
	{
		return this.properties.map(callback)
	}

	async projected(result: ProjectionResult, output?: ListColumnOutput, objectOf?: ColumnObject)
	{
		return renderProjectedRows(result, this.properties, output, objectOf)
	}

	readOptions(options = new Array<Option>)
	{
		return options
	}

	remove(name: string)
	{
		this.properties = this.properties.filter(property => property.name !== name)
	}

	serialize()
	{
		return this.properties.map(property => property.name)
	}

	unserialize(data: string[], type: Type<T>)
	{
		this.properties = data.flatMap(name => {
			try   { return [new ListColumn(type, name)] }
			catch { return [] }
		})
		this.configured = true
	}

	unshift(property: ListColumn)
	{
		return this.properties.unshift(property)
	}

}

async function loadColumnObjects<T extends object>(
	result: ProjectionResult<T>, columns: readonly ListColumn[]
): Promise<ProjectionResult<T>>
{
	const ids     = new Map<Type, Map<string, Identifier>>()
	const objects = new Map<Type, Map<string, object>>()

	function collect(column: ListColumn, cell: ProjectionCell): void
	{
		if (cell.kind !== 'value') return
		if (column.component) {
			for (const value of cell.value as ProjectionCell[]) {
				collect(column.component.column, value)
			}
			return
		}
		if (!column.fullObject || !column.target) return
		const id = (cell.value as { id?: unknown } | null)?.id
		if (!isIdentifier(id)) {
			throw new SelectionError('unsupported-selection', 'Missing object identity: ' + column.name)
		}
		let selected = ids.get(column.target)
		if (!selected) {
			ids.set(column.target, selected = new Map())
		}
		selected.set(String(id), id)
	}

	for (const row of result.rows) {
		columns.forEach((column, index) => collect(column, row.cells[index]))
	}
	if (!ids.size) return result

	for (const [type, selected] of ids) {
		const loaded = await dataSource().readMultiple(type, [...selected.values()])
		objects.set(type, new Map(loaded.map(object => [String(object.id), object])))
	}

	function replace(column: ListColumn, cell: ProjectionCell): ProjectionCell
	{
		if (cell.kind !== 'value') return cell
		if (column.component) {
			return {
				...cell,
				value: (cell.value as ProjectionCell[]).map(value => replace(column.component!.column, value))
			}
		}
		if (!column.fullObject || !column.target) return cell
		const id     = (cell.value as { id: Identifier }).id
		const object = objects.get(column.target)?.get(String(id))
		return object
			? { kind: 'value', loadedFields: column.fields, value: object }
			: { kind: 'absent', at: column.name }
	}

	return {
		...result,
		rows: result.rows.map(row => ({
			...row,
			cells: columns.map((column, index) => replace(column, row.cells[index]))
		}))
	}
}

export async function projectColumnOutput<T extends object>(
	type: Type<T>, source: Columns<T> | readonly ListColumn[], search: SearchType<T>, options: Option[],
	access: ListAccess, view?: ListColumnsView
)
{
	const authorised  = new Set<string>()
	const columns     = [...source]
	const extraFields = new Set<string>()
	const fullColumns = new Set<ListColumn>()
	const projected   = new Set<ListColumn>()
	for (const column of columns) {
		const fields = view?.objectFields?.(column)
		if (!fields) continue
		const paths = ('projected' in fields)
			? fields.projected
			: fields
		if ('projected' in fields) {
			projected.add(column)
			for (const field of paths) {
				extraFields.add(field)
			}
		}
		else {
			fullColumns.add(column)
		}
		for (const field of paths) {
			if (authorised.has(field)) continue
			await access.authorise(field)
			authorised.add(field)
		}
	}
	const result = await projectColumns(type, columns, search, options, extraFields)
	await view?.prepareOutput?.(columns, result.rows.map(row => row.rootId), access)

	let   objectOf: ColumnObject | undefined
	if (fullColumns.size || projected.size) {
		const ids     = result.rows.filter(row => fullColumns.size || !row.object).map(row => row.rootId)
		const objects = ids.length
			? await dataSource().search(type, search, [new Identifiers(ids)])
			: []
		const byId  = new Map(objects.map(object => [String(object.id), object]))
		const roots = new Map(result.rows.map(row => [String(row.rootId), row.object]))
		objectOf    = (column, id) => {
			if (fullColumns.has(column)) {
				return byId.get(String(id))
			}
			if (projected.has(column)) {
				return roots.get(String(id)) ?? byId.get(String(id))
			}
		}
	}

	return ('projected' in source)
		? source.projected(result, view?.output, objectOf)
		: renderProjectedRows(result, columns, view?.output, objectOf)
}

export async function projectColumns<T extends object>(
	type: Type<T>, columns: readonly ListColumn[], search: SearchType<T>, options: Option[],
	extraFields?: ReadonlySet<string>
): Promise<ProjectionResult<T>>
{
	return loadColumnObjects(await selectColumns(type, columns, search, options, extraFields), columns)
}

async function selectColumns<T extends object>(
	type: Type<T>, columns: readonly ListColumn[], search: SearchType<T>, options: Option[],
	extraFields?: ReadonlySet<string>
): Promise<ProjectionResult<T>>
{
	const singular                = columns.filter(column => !column.multiple)
	const selections: Selection[] = singular.map(column => column.selection())
	const parents                 = [...new Set(columns.flatMap(column => column.component?.parent
		? [column.component.parent]
		: []
	))]
		.filter(path => !singular.some(column => column.name === path))
	selections.push(...parents.map(path => ({ path, objectFields: [] })))
	if (extraFields?.size) {
		const selected = new Set(['id', ...singular.map(column => column.name), ...parents])
		for (const field of extraFields) {
			if (selected.has(field)) continue
			const { target } = resolvePropertyPath(type, field)
			selections.push(target ? { path: field, objectFields: [] } : field)
		}
	}
	const result = await dataSource().select(type, selections, search, options)
	if (!columns.some(column => column.multiple)) {
		if (selections.length === columns.length) return result
		return {
			...result,
			columns: result.columns.slice(0, columns.length),
			rows:    result.rows.map(row => ({ ...row, cells: row.cells.slice(0, columns.length) }))
		}
	}

	const projectedColumns = columns.map(column => ({ path: column.name, kind: column.multiple
		? 'scalar' as const
		: result.columns[singular.indexOf(column)].kind }))
	if (!result.rows.length) return { ...result, columns: projectedColumns }

	const ids        = result.rows.map(row => row.rootId)
	const direct     = columns.filter(column => column.multiple && !column.component)
	const objects    = direct.length ? await dataSource().search(type, search, [new Identifiers(ids)]) : []
	const byId       = new Map(objects.map(object => [String(object.id), object]))
	const components = new Map<string, Map<string, ProjectionCell[]>>()

	for (const path of new Set(columns.flatMap(column => column.component ? [column.component.path] : []))) {
		const grouped   = columns.filter(column => column.component?.path === path)
		const component = grouped[0].component!
		const parentIds = result.rows.map(row => {
			if (!component.parent) return row.rootId
			const index = singular.findIndex(column => column.name === component.parent)
			const cell  = row.cells[index < 0 ? singular.length + parents.indexOf(component.parent) : index]
			return (cell.kind === 'value') ? (cell.value as { id: string | number } | null)?.id : undefined
		})
		const selectedIds = [...new Set(parentIds.filter((id): id is string | number => id !== undefined))]
		const selections  = new Map<string, Selection>([
			[component.inverse, { path: component.inverse, objectFields: [] }]
		])
		for (const column of grouped) {
			selections.set(column.component!.column.name, column.component!.column.selection())
		}
		const names  = [...selections.keys()]
		const values = selectedIds.length
			? await dataSource().select(
				component.type, [...selections.values()], { [component.inverse]: selectedIds }, [new Sort([])]
			)
			: undefined
		for (const column of grouped) {
			const byParent = new Map<string, ProjectionCell[]>()
			for (const row of values?.rows ?? []) {
				const owner = row.cells[0]
				if (owner.kind !== 'value' || !owner.value) continue
				const id    = String((owner.value as { id: string | number }).id)
				let   cells = byParent.get(id)
				if (!cells) {
					byParent.set(id, cells = [])
				}
				cells.push(row.cells[names.indexOf(column.component!.column.name)])
			}
			components.set(column.name, new Map(
				result.rows.map((row, index) => [String(row.rootId), byParent.get(String(parentIds[index])) ?? []])
			))
		}
	}
	return {
		columns:  projectedColumns,
		rootType: type,
		rows:     await Promise.all(result.rows.map(async row => {
			const object = byId.get(String(row.rootId))
			const cells  = await Promise.all(columns.map(async column => {
				if (!column.multiple) {
					return row.cells[singular.indexOf(column)]
				}
				if (column.component) {
					return {
						kind:  'value' as const,
						value: components.get(column.name)!.get(String(row.rootId)) ?? []
					}
				}
				const value = object
					? await object[column.name as keyof T]
					: []
				return {
					kind:  'value' as const,
					value: value ?? []
				} satisfies ProjectionCell
			}))
			return { ...row, cells }
		}))
	}
}

function renderProjectedRows(
	result: ProjectionResult, columns: readonly ListColumn[], output?: ListColumnOutput, objectOf?: ColumnObject
)
{
	if (
		result.columns.some((column, index) => column.path !== columns[index]?.name)
		|| (result.columns.length !== columns.length)
	) {
		throw new Error('Projection columns do not match the list')
	}

	return Promise.all(result.rows.map(async row => ({
		id: row.rootId,
		properties: await Promise.all(columns.map(async (column, index) => {
			const object = objectOf?.(column, row.rootId)
			return { outputOptionalContainer: await column.output(row.cells[index], output, object) }
		}))
	})))
}
