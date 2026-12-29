/**
 * What a write-only token is answered for a reading that may have been stored
 * before: what the request sent, and the row's id and source. The stored row
 * can carry a note, a value or a time of the person's own, and a token that
 * cannot read gets none of them.
 */
export function writeOnlyAnswer<
  Row extends { id: string; type: string; unit: string; source: string },
>(
  row: Row,
  sent: {
    value: number;
    measuredAt: Date;
    notes?: string | null;
    deviceType?: string | null;
  },
) {
  return {
    id: row.id,
    type: row.type,
    value: sent.value,
    unit: row.unit,
    measuredAt: sent.measuredAt,
    source: row.source,
    notes: sent.notes ?? null,
    glucoseContext: null,
    deviceType: sent.deviceType ?? null,
  };
}
