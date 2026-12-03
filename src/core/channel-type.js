/**
 * Stateless traffic channel classification & referring-domain type lookup.
 *
 * Upstream PostHog references:
 * - posthog/hogql/database/schema/channel_type.py (_initial_default_channel_rules_expr, create_channel_type_expr)
 * - posthog/models/channel_type/channel_definitions.json (1,559 official source/medium rules)
 * - posthog/models/channel_type/ai_sources.py
 *
 * Decoupled from: ClickHouse channel_definition_dict, HogQL AST, and Django settings.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CHANNEL_DEFINITIONS_PATH = join(__dirname, '..', 'data', 'channel_definitions.json')

/** @type {Array<[string, string, string | null, string | null, string | null, boolean]>} */
const RAW_DEFINITIONS = JSON.parse(readFileSync(CHANNEL_DEFINITIONS_PATH, 'utf8'))

const SOURCE_MAP = new Map()
const MEDIUM_MAP = new Map()

for (const [domain, kind, domainType, typeIfPaid, typeIfOrganic, isMobileAppId] of RAW_DEFINITIONS) {
    const key = String(domain).toLowerCase()
    const entry = {
        domain: key,
        kind,
        domainType: domainType || null,
        typeIfPaid: typeIfPaid || null,
        typeIfOrganic: typeIfOrganic || null,
        isMobileAppId: Boolean(isMobileAppId),
    }
    if (kind === 'source') {
        SOURCE_MAP.set(key, entry)
    } else if (kind === 'medium') {
        MEDIUM_MAP.set(key, entry)
    }
}

const PAID_MEDIUMS = new Set(['cpc', 'cpm', 'cpv', 'cpa', 'ppc', 'retargeting'])
const SHOPPING_CAMPAIGN_REGEX = /^(.*(([^a-df-z]|^)shop|shopping).*)$/
const VIDEO_CAMPAIGN_REGEX = /^(.*video.*)$/

function normalizeNullableLower(val) {
    if (val === null || val === undefined) {
        return null
    }
    const str = String(val).trim()
    if (!str || str.toLowerCase() === 'null') {
        return null
    }
    return str.toLowerCase()
}

/**
 * Looks up a source or referring domain in `channel_definitions.json`.
 * Checks exact match first, then strips `www.`, then walks parent domains
 * (e.g. `chat.openai.com` matches AI before `openai.com`; `m.facebook.com` falls back to `facebook.com`).
 * @param {string | null} value
 */
export function lookupSourceEntry(value) {
    const normalized = normalizeNullableLower(value)
    if (!normalized || normalized === '$direct') {
        return null
    }
    if (SOURCE_MAP.has(normalized)) {
        return SOURCE_MAP.get(normalized)
    }
    const withoutWww = normalized.startsWith('www.') ? normalized.slice(4) : normalized
    if (SOURCE_MAP.has(withoutWww)) {
        return SOURCE_MAP.get(withoutWww)
    }
    const labels = withoutWww.split('.')
    for (let i = 1; i < labels.length - 1; i++) {
        const candidate = labels.slice(i).join('.')
        if (SOURCE_MAP.has(candidate)) {
            return SOURCE_MAP.get(candidate)
        }
    }
    return null
}

export function lookupMediumEntry(value) {
    const normalized = normalizeNullableLower(value)
    if (!normalized) {
        return null
    }
    return MEDIUM_MAP.get(normalized) ?? null
}

/**
 * Classifies a referring domain into Search / Social / Shopping / AI / Email / Video / $direct / null.
 * @param {string | null | undefined} referringDomain
 * @returns {string | null}
 */
export function lookupDomainType(referringDomain) {
    if (referringDomain === '$direct') {
        return '$direct'
    }
    return lookupSourceEntry(referringDomain)?.domainType ?? null
}

function evaluateCustomCondition(fieldValue, op, targetValue) {
    const strVal = fieldValue === null || fieldValue === undefined ? null : String(fieldValue)
    switch (op) {
        case 'exact':
            return strVal === targetValue
        case 'is_not':
            return strVal !== targetValue
        case 'is_set':
            return strVal !== null && strVal !== ''
        case 'is_not_set':
            return strVal === null || strVal === ''
        case 'icontains':
            return strVal !== null && strVal.toLowerCase().includes(String(targetValue).toLowerCase())
        case 'not_icontains':
            return strVal === null || !strVal.toLowerCase().includes(String(targetValue).toLowerCase())
        case 'regex':
            return strVal !== null && new RegExp(String(targetValue)).test(strVal)
        case 'not_regex':
            return strVal === null || !new RegExp(String(targetValue)).test(strVal)
        default:
            return false
    }
}

function evaluateCustomRules(input, customRules) {
    if (!Array.isArray(customRules) || customRules.length === 0) {
        return null
    }
    const fieldValues = {
        utm_source: input.source ?? null,
        utm_medium: input.medium ?? null,
        utm_campaign: input.campaign ?? null,
        url: input.url ?? null,
        hostname: input.hostname ?? null,
        pathname: input.pathname ?? null,
        referring_domain: input.referringDomain ?? null,
    }
    for (const rule of customRules) {
        if (!rule || !Array.isArray(rule.items) || rule.items.length === 0) {
            continue
        }
        const results = rule.items.map((item) => {
            const fv = fieldValues[item.key]
            if (Array.isArray(item.value)) {
                if (item.value.length === 0) {
                    return true
                }
                return item.value.some((v) => evaluateCustomCondition(fv, item.op, v))
            }
            return evaluateCustomCondition(fv, item.op, item.value)
        })
        const combiner = String(rule.combiner || 'AND').toUpperCase()
        const matched = combiner === 'OR' ? results.some(Boolean) : results.every(Boolean)
        if (matched) {
            return rule.channel_type
        }
    }
    return null
}

/**
 * Classifies traffic acquisition channel using PostHog's exact default decision tree
 * (plus optional custom channel rules).
 *
 * @param {object} input
 * @param {string | null} [input.source]
 * @param {string | null} [input.medium]
 * @param {string | null} [input.campaign]
 * @param {string | null} [input.referringDomain]
 * @param {string | null} [input.url]
 * @param {string | null} [input.hostname]
 * @param {string | null} [input.pathname]
 * @param {boolean} [input.hasGclid]
 * @param {boolean} [input.hasFbclid]
 * @param {string | null} [input.gadSource]
 * @param {Array<Record<string, any>>} [customRules]
 * @returns {{ channelType: string, matchedRule: string, domainType: string | null }}
 */
export function classifyChannelType(input = {}, customRules = []) {
    const customMatch = evaluateCustomRules(input, customRules)
    const domainType = lookupDomainType(input.referringDomain)

    if (customMatch) {
        return { channelType: customMatch, matchedRule: 'custom_channel_rule', domainType }
    }

    const campaign = normalizeNullableLower(input.campaign)
    const medium = normalizeNullableLower(input.medium)
    const source = normalizeNullableLower(input.source)
    const gadSource = normalizeNullableLower(input.gadSource)
    const referringDomain = input.referringDomain === null || input.referringDomain === undefined
        ? null
        : String(input.referringDomain).trim() || null
    const hasGclid = Boolean(input.hasGclid)
    const hasFbclid = Boolean(input.hasFbclid)

    // 1. Cross Network
    if (campaign && /cross-network/.test(campaign)) {
        return { channelType: 'Cross Network', matchedRule: 'campaign:cross-network', domainType }
    }

    // 2. Paid branch
    const isPaid =
        (medium !== null && (PAID_MEDIUMS.has(medium) || medium.startsWith('paid'))) ||
        hasGclid ||
        gadSource !== null

    if (isPaid) {
        const paidBySource = lookupSourceEntry(source)?.typeIfPaid
        if (paidBySource) {
            return { channelType: paidBySource, matchedRule: `paid_source:${source}`, domainType }
        }
        if (campaign && SHOPPING_CAMPAIGN_REGEX.test(campaign)) {
            return { channelType: 'Paid Shopping', matchedRule: 'paid_campaign:shopping', domainType }
        }
        const paidByMedium = lookupMediumEntry(medium)?.typeIfPaid
        if (paidByMedium) {
            return { channelType: paidByMedium, matchedRule: `paid_medium:${medium}`, domainType }
        }
        const paidByRef = lookupSourceEntry(referringDomain)?.typeIfPaid
        if (paidByRef) {
            return { channelType: paidByRef, matchedRule: `paid_referring_domain:${referringDomain}`, domainType }
        }
        if (gadSource === '1') {
            return { channelType: 'Paid Search', matchedRule: 'gad_source:1', domainType }
        }
        if (campaign && VIDEO_CAMPAIGN_REGEX.test(campaign)) {
            return { channelType: 'Paid Video', matchedRule: 'paid_campaign:video', domainType }
        }
        if (hasFbclid) {
            return { channelType: 'Paid Social', matchedRule: 'paid:has_fbclid', domainType }
        }
        return { channelType: 'Paid Unknown', matchedRule: 'paid:fallback', domainType }
    }

    // 3. Direct branch
    if (
        referringDomain === '$direct' &&
        medium === null &&
        (source === null || source === '(direct)' || source === 'direct' || source === '$direct') &&
        !hasFbclid
    ) {
        return { channelType: 'Direct', matchedRule: 'direct:no_referrer_no_utm', domainType }
    }

    // 4. Organic branch
    const organicBySource = lookupSourceEntry(source)?.typeIfOrganic
    if (organicBySource) {
        return { channelType: organicBySource, matchedRule: `organic_source:${source}`, domainType }
    }
    if (campaign && SHOPPING_CAMPAIGN_REGEX.test(campaign)) {
        return { channelType: 'Organic Shopping', matchedRule: 'organic_campaign:shopping', domainType }
    }
    const organicByMedium = lookupMediumEntry(medium)?.typeIfOrganic
    if (organicByMedium) {
        return { channelType: organicByMedium, matchedRule: `organic_medium:${medium}`, domainType }
    }
    const organicByRef = lookupSourceEntry(referringDomain)?.typeIfOrganic
    if (organicByRef) {
        return { channelType: organicByRef, matchedRule: `organic_referring_domain:${referringDomain}`, domainType }
    }
    if (campaign && VIDEO_CAMPAIGN_REGEX.test(campaign)) {
        return { channelType: 'Organic Video', matchedRule: 'organic_campaign:video', domainType }
    }
    if (medium && /push$/.test(medium)) {
        return { channelType: 'Push', matchedRule: 'organic_medium:push', domainType }
    }
    if (hasFbclid) {
        return { channelType: 'Organic Social', matchedRule: 'organic:has_fbclid', domainType }
    }
    if (referringDomain === '$direct') {
        return { channelType: 'Direct', matchedRule: 'organic:direct_fallback', domainType }
    }
    if (referringDomain !== null) {
        return { channelType: 'Referral', matchedRule: `organic_referral:${referringDomain}`, domainType }
    }

    return { channelType: 'Unknown', matchedRule: 'fallback:unknown', domainType }
}
