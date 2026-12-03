/**
 * Stateless DOM elements chain extraction, serialization, and parsing.
 *
 * Upstream PostHog references:
 * - nodejs/src/common/utils/elements-chain.ts (elementsToString, chainToElements, extractElements)
 * - nodejs/src/ingestion/common/steps/event-processing/create-event.ts (getElementsChain)
 *
 * Decoupled from: Sentry captureException, Prometheus counters, and native RE2 binding.
 */

import { escapeQuotes } from './validation.js'

const SPLIT_CHAIN_REGEX = /(?:[^\s;"]|"(?:[^"\\]|\\.)*")+/g
const SPLIT_CLASS_ATTRIBUTES_REGEX = /(.*?)($|:([a-zA-Z\-_0-9]*=.*))/g
const PARSE_ATTRIBUTES_REGEX = /((.*?)="((?:\\"|[^"])*)")/gm
const NEW_LINE_REGEX = /\\n/g

/**
 * @typedef {Object} ElementNode
 * @property {string} [text]
 * @property {string} [tag_name]
 * @property {string} [href]
 * @property {string[]} [attr_class]
 * @property {string} [attr_id]
 * @property {number} [nth_child]
 * @property {number} [nth_of_type]
 * @property {Record<string, any>} [attributes]
 * @property {number} [order]
 */

function extractAttrClass(el) {
    const attrClass = el?.['attr__class']
    if (!attrClass) {
        return undefined
    }
    if (Array.isArray(attrClass)) {
        return attrClass.map(String).filter(Boolean)
    }
    return String(attrClass).split(' ').filter(Boolean)
}

/**
 * Normalizes raw `$elements` array sent by browser SDKs into structured ElementNode objects.
 * Applies PostHog length limits: text <= 400 chars, href <= 2048 chars.
 * @param {Array<Record<string, any>>} elements
 * @returns {ElementNode[]}
 */
export function extractElements(elements) {
    if (!Array.isArray(elements)) {
        return []
    }
    return elements.map((el) => ({
        text: typeof el['$el_text'] === 'string' ? el['$el_text'].slice(0, 400) : undefined,
        tag_name: el['tag_name'],
        href: typeof el['attr__href'] === 'string' ? el['attr__href'].slice(0, 2048) : undefined,
        attr_class: extractAttrClass(el),
        attr_id: el['attr__id'],
        nth_child: el['nth_child'],
        nth_of_type: el['nth_of_type'],
        attributes: Object.fromEntries(
            Object.entries(el).filter(([key, val]) => key.startsWith('attr__') && val !== undefined && val !== null)
        ),
    }))
}

/**
 * Serializes ElementNode[] into PostHog's compact `elements_chain` ClickHouse string format.
 * Format per element: `<tag>.<sorted_classes>:<sorted_key="escaped_val"...>` joined by `;`.
 * @param {ElementNode[]} elements
 * @returns {string}
 */
export function elementsToString(elements) {
    if (!Array.isArray(elements) || elements.length === 0) {
        return ''
    }
    const ret = elements.map((element) => {
        let elString = ''
        if (element.tag_name) {
            elString += element.tag_name
        }
        if (element.attr_class && element.attr_class.length > 0) {
            const sortedClasses = [...element.attr_class].sort()
            for (const singleClass of sortedClasses) {
                elString += `.${String(singleClass).replace(/"/g, '')}`
            }
        }
        const rawAttributes = {
            ...(element.text ? { text: element.text } : {}),
            'nth-child': element.nth_child ?? 0,
            'nth-of-type': element.nth_of_type ?? 0,
            ...(element.href ? { href: element.href } : {}),
            ...(element.attr_id ? { attr_id: element.attr_id } : {}),
            ...(element.attributes || {}),
        }
        const sortedEntries = Object.entries(rawAttributes)
            .filter(([, value]) => value !== undefined && value !== null)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, value]) => [escapeQuotes(key.toString()), escapeQuotes(value.toString())])

        elString += ':'
        elString += sortedEntries.map(([key, value]) => `${key}="${value}"`).join('')
        return elString
    })
    return ret.join(';')
}

/**
 * Parses a PostHog `elements_chain` string back into structured ElementNode objects.
 * @param {string} chain
 * @returns {ElementNode[]}
 */
export function chainToElements(chain) {
    const elements = []
    if (!chain || typeof chain !== 'string') {
        return elements
    }

    const cleanedChain = chain.replaceAll(NEW_LINE_REGEX, '')
    const parts = Array.from(cleanedChain.matchAll(SPLIT_CHAIN_REGEX)).map((r) => r[0])

    parts.forEach((elString, index) => {
        const elStringSplit = Array.from(elString.matchAll(SPLIT_CLASS_ATTRIBUTES_REGEX))[0]
        if (!elStringSplit) {
            return
        }
        const attributes =
            elStringSplit.length > 3 && elStringSplit[3]
                ? Array.from(elStringSplit[3].matchAll(PARSE_ATTRIBUTES_REGEX)).map((a) => [a[2], a[3]])
                : []

        /** @type {ElementNode} */
        const element = {
            attributes: {},
            order: index,
        }

        if (elStringSplit[1]) {
            const tagAndClass = elStringSplit[1].split('.')
            element.tag_name = tagAndClass[0]
            if (tagAndClass.length > 1) {
                element.attr_class = tagAndClass.slice(1).filter(Boolean)
            }
        }

        for (const [key, value] of attributes) {
            const unescapedValue = value.replace(/\\"/g, '"')
            if (key === 'href') {
                element.href = unescapedValue
            } else if (key === 'nth-child') {
                element.nth_child = parseInt(unescapedValue, 10)
            } else if (key === 'nth-of-type') {
                element.nth_of_type = parseInt(unescapedValue, 10)
            } else if (key === 'text') {
                element.text = unescapedValue
            } else if (key === 'attr_id') {
                element.attr_id = unescapedValue
            } else if (key) {
                element.attributes[key] = unescapedValue
            }
        }
        elements.push(element)
    })

    return elements
}

/**
 * Purely extracts `elementsChain` and `parsedElements` from an event's properties object.
 * Mutates `properties` only if `mutateProperties: true` (default false — operates safely).
 *
 * @param {Record<string, any>} properties
 * @param {{ stripSourceKeys?: boolean }} [options]
 * @returns {{ elementsChain: string, parsedElements: ElementNode[], source: 'elements_chain' | 'elements' | 'none' }}
 */
export function extractElementsChainFromProperties(properties, { stripSourceKeys = false } = {}) {
    if (!properties || typeof properties !== 'object') {
        return { elementsChain: '', parsedElements: [], source: 'none' }
    }

    let elementsChain = ''
    let parsedElements = []
    /** @type {'elements_chain' | 'elements' | 'none'} */
    let source = 'none'

    if (typeof properties['$elements_chain'] === 'string' && properties['$elements_chain'].length > 0) {
        elementsChain = properties['$elements_chain']
        parsedElements = chainToElements(elementsChain)
        source = 'elements_chain'
    } else if (Array.isArray(properties['$elements']) && properties['$elements'].length > 0) {
        parsedElements = extractElements(properties['$elements']).map((el, idx) => ({
            ...el,
            order: idx,
        }))
        elementsChain = elementsToString(parsedElements)
        source = 'elements'
    }

    if (stripSourceKeys) {
        delete properties['$elements_chain']
        delete properties['$elements']
    }

    return { elementsChain, parsedElements, source }
}
