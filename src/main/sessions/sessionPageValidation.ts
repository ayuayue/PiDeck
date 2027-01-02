// Validate decoded values once. IPC reports a field-specific error, while
// HTTP keeps its empty-page response for invalid or ambiguous requests.
export function validPageCursor(value: unknown): value is number | undefined {
	return value === undefined || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}
export function validPageSize(value: unknown): value is number | undefined {
	return value === undefined || (typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 1000);
}
export function validAutomationRunId(value: unknown): value is string {
	return typeof value === "string" && value.length <= 256 && value.trim().length > 0;
}
