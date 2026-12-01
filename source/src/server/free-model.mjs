// Fail closed on absent/unknown prices. Never strip the :free routing suffix.
export function isFreeEntry(row) {
 const zero = value => value === 0 || (typeof value === 'string' && /^0(?:\.0+)?$/.test(value));
 return typeof row?.id === 'string' && row.id.endsWith(':free') && zero(row.pricing?.prompt) && zero(row.pricing?.completion) && Object.values(row.pricing).every(zero);
}
