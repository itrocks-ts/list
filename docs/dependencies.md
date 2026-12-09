# Session state dependency binding

## Integration with the it.rocks framework

The [it.rocks framework](https://github.com/itrocks-ts/framework) binds the `listSessionDependsOn` callbacks
in `src/custom-list.ts`
through `src/dependencies.ts:bind()`.
It delegates explicit saved-list loading to [`custom-list`](https://github.com/itrocks-ts/custom-list)
and records the modification marker separately from the list settings.
`listDependsOn({ view })` includes its breadcrumb view in the full list response.

## Integration outside the it.rocks framework

`listSessionDependsOn(overrides: Partial<ListSessionDependencies>)` from `@itrocks/list/session-state`
merges callbacks without removing unspecified defaults. Both callbacks default to no operation.

```ts
import { listSessionDependsOn } from '@itrocks/list/session-state'

listSessionDependsOn({
	prepare: async request => { /* Apply a requested saved configuration before loading the list. */ },
	changed: (request, type) => { /* Mark the active configuration modified. */ }
})
```

`prepare(request: action-request.Request): Promise<Response | void>` runs before session restoration.
A returned [`request-response.Response`](https://github.com/itrocks-ts/request-response) ends the request early.
`changed(request: request-response.Request, type: Type): void` runs after a changed state is persisted.
This compares consecutive applied settings, never the saved file, and ignores empty filter placeholders.

No callback changes the data source, mandatory record scope or path authorisation.

`listDependsOn({ view })` from `@itrocks/list` accepts an asynchronous request-scoped callback returning
`{ template, ...data }` or `undefined`. Its default returns `undefined`.
The full list template includes this view inside the article, after applied settings are persisted.
Feed pages, column JSON and column-only persistence responses do not render this view.
The host owns the supplied template and its data; the list does not depend on the host's view package.

`listDependsOn({ selection })` can supply a header fragment, optional `footer` and `footerSummary` fragments before
and after the selection actions, and a handler for updates. The view callback receives the request, effective list
criteria and result count. `resolveListSearch` from `@itrocks/list/search` captures the criteria from the routed HTML
list action, including its mandatory scope and path authorisation.

`listDependsOn({ columnsView })` supplies a renderer for selected cells and an optional view fragment for the full
list. The callback receives the list type and its first applied sort entry, if any. Its
`output(column, cell, property)` callback can return HTML, including an empty string, or `undefined` to use the
standard renderer. It may also return a promise. The third argument is a `ReflectPropertyPath` with the full column
path and the root class. Return the display dependency paths from `objectFields(column)` to attach the source
object to that reflection. Return `{ projected: paths }` when scalar paths provide everything the renderer
needs. List can then use the partial root object from the primary query. An array of paths requests a full
object. List authorises the paths before fetching values and uses the effective criteria for any full-object lookup.
The same callback applies to the initial list, feed rows, and cells added by the column selector. The optional
`view` follows the usual `{ template, ...data }` contract. The optional `sort` replaces the storage sort for the
initial list and feed rows while retaining the applied sort and direction in the interface.

With `searchOnOwner(property)`, a column extension can make a filter search the object owning the configured
property. List applies the same representative matching used for object columns and authorises the resulting
paths. For a property at the root, the filter searches the listed object.

`searchModifiers.characters` declares optional prefix characters. List stores the original column input and compiles
the text after the prefix. Spaces can delimit groups of prefix characters within an input and are preserved between
groups. A prefix on its own contributes no column condition. When a prefix accompanies user
criteria, `searchModifiers.expand(criteria, scopedCriteria, prefixes, access, scope)` can return the effective search.
The callback receives the authorised user criteria, the scoped criteria, one modifier string per input and the
mandatory scope when supplied. The extension authorises any additional paths it uses. List applies the mandatory
scope to the expanded search before counting, fetching feed rows or resolving a selection.
