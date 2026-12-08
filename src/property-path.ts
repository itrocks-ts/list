import { fileOf }              from '@itrocks/class-file'
import { Type }                from '@itrocks/class-type'
import { formerNameOf }        from '@itrocks/former-name'
import { PropertyPathError }   from '@itrocks/reflect-path'
import { resolvePropertyPath } from '@itrocks/reflect-path'
import { ReflectClass }        from '@itrocks/reflect'

export function resolveListPath(type: Type, path: string): string | undefined
{
	if (typeof path !== 'string') return undefined
	const names    = path.split('.')
	const resolved = new Array<string>()
	let   target: Type | undefined = type
	try {
		for (const name of names) {
			if (!name || !target) return undefined
			if (!fileOf(target))  return path
			const owner: ReflectClass<Record<string, unknown>> = new ReflectClass(target as Type<Record<string, unknown>>)
			let property = name
			if (!Object.hasOwn(owner.propertyTypes, name)) {
				const matches = Object.keys(owner.propertyTypes).filter(key => formerNameOf(owner.type, key).includes(name))
				if (matches.length !== 1) return undefined
				property = matches[0]
			}
			resolved.push(property)
			target = resolvePropertyPath(owner, property).target
		}
	}
	catch (error) {
		if (error instanceof PropertyPathError) return undefined
		throw error
	}
	return resolved.join('.')
}
