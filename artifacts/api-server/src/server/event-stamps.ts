// Raw SQL results can contain PostgreSQL timestamp strings. Always send the
// member app an ISO 8601 timestamp that Hermes and browsers parse consistently.
export function serializeEventStamps(rows: Record<string, unknown>[]) {
  return rows.map(row => {
    const value = row.checkedInAt;
    const date = value instanceof Date ? value : new Date(String(value));
    if (!value || !Number.isFinite(date.getTime())) throw new Error('Invalid attendance timestamp');
    return { eventId: row.eventId, eventTitle: row.eventTitle, checkedInAt: date.toISOString() };
  });
}
