/**
 * The Daylio import's tag map rides in the request's address, so it is
 * bounded by what an address carries through a reverse proxy (nginx reads
 * 8 KB lines by default). A leaf module: the import sheet checks the same
 * number the route enforces, on the encoded map, before it sends.
 */
export const DAYLIO_TAG_MAP_MAX_CHARS = 6000;
