import { getAppLanguage } from '@/shared/i18n/locale';
import { messages } from '@/shared/i18n/messages';

/** Invalid successful responses are not transient network failures. Never expose their contents. */
export class InvalidResponseError extends Error {
    constructor() {
        super(messages[getAppLanguage()].invalidServerResponse);
        this.name = 'InvalidResponseError';
    }
}

export function invalidResponse(): never {
    throw new InvalidResponseError();
}

export function readRecord(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) invalidResponse();
    return value as Record<string, unknown>;
}

export function readArray(value: unknown, maximum?: number): unknown[] {
    if (!Array.isArray(value) || (maximum !== undefined && value.length > maximum)) invalidResponse();
    return value;
}

export function readId(value: unknown): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) invalidResponse();
    return value;
}

export function readCount(value: unknown): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalidResponse();
    return value;
}

export function readFinite(value: unknown, minimum: number, maximum = Infinity): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) invalidResponse();
    return value;
}

export function readBoolean(value: unknown): boolean {
    if (typeof value !== 'boolean') invalidResponse();
    return value;
}

export function readText(value: unknown): string {
    if (typeof value !== 'string') invalidResponse();
    return value;
}

export function readNullableText(value: unknown): string | null {
    return value === null ? null : readText(value);
}

export function readTimestamp(value: unknown): string {
    const timestamp = readText(value);
    if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(timestamp) || !Number.isFinite(Date.parse(timestamp))) invalidResponse();
    const day = new Date(`${timestamp.slice(0, 10)}T00:00:00Z`);
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== timestamp.slice(0, 10)) invalidResponse();
    return timestamp;
}

export function readCursor(value: unknown, previous?: string): string | null {
    if (value === null) return null;
    if (typeof value !== 'string' || value === previous || !/^[A-Za-z0-9_-]{1,342}\.[A-Za-z0-9_-]{43}$/.test(value)) invalidResponse();
    return value;
}

export function requireUnique<T>(items: T[], key: (item: T) => string | number): T[] {
    const keys = new Set<string | number>();
    for (const item of items) {
        const identity = key(item);
        if (keys.has(identity)) invalidResponse();
        keys.add(identity);
    }
    return items;
}
