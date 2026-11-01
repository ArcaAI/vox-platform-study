/**
 * Platform id grammar (8-4-4-4-12 hex). NOT `@IsUUID()`: seeded / system ids such as
 * `70000000-0000-0000-0000-000000000040` carry no RFC version nibble and would be refused.
 * Same pattern as `open-consultation.request.ts`.
 */
export const INBOX_PLATFORM_ID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
