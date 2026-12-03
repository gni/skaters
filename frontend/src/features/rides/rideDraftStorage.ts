import { MAX_TRACK_POINTS, MAX_RIDE_TIMESTAMP_MS } from '@/shared/utils/rideLimits';

export type RideDraftInput = {
    userId: number;
    clientRideId: string;
    startedAt: number;
    stoppedAt: number | null;
    title: string;
    path: [number, number, number][];
    revision?: number;
};

export type RideDraft = RideDraftInput & {
    updatedAt: number;
};

export const RIDE_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

const DATABASE_NAME = 'skaters-ride-drafts';
const DATABASE_VERSION = 1;
const STORE_NAME = 'drafts';

export type RideDraftStorageErrorCode =
    | 'unavailable'
    | 'blocked'
    | 'open'
    | 'invalid'
    | 'conflict'
    | 'quota'
    | 'save'
    | 'load'
    | 'delete';

export class RideDraftStorageError extends Error {
    constructor(
        public readonly code: RideDraftStorageErrorCode,
        message: string,
        public readonly originalError?: unknown,
    ) {
        super(message);
        this.name = 'RideDraftStorageError';
    }
}

let databaseConnection: IDBDatabase | null = null;
let databaseOpening: Promise<IDBDatabase> | null = null;

function normalizeStorageError(
    error: unknown,
    operation: 'open' | 'save' | 'load' | 'delete',
): RideDraftStorageError {
    if (error instanceof RideDraftStorageError) return error;

    const name =
        typeof error === 'object' && error !== null && 'name' in error
            ? String(error.name)
            : '';

    if (name === 'QuotaExceededError') {
        return new RideDraftStorageError(
            'quota',
            'Device storage is full. Ride recovery could not be saved.',
            error,
        );
    }

    return new RideDraftStorageError(
        operation,
        `Ride draft ${operation} failed.`,
        error,
    );
}

function openDatabase(): Promise<IDBDatabase> {
    if (databaseConnection) {
        return Promise.resolve(databaseConnection);
    }

    if (databaseOpening) return databaseOpening;

    if (typeof indexedDB === 'undefined') {
        return Promise.reject(
            new RideDraftStorageError(
                'unavailable',
                'IndexedDB is unavailable in this browser.',
            ),
        );
    }

    const opening = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
        let settled = false;

        const fail = (error: RideDraftStorageError) => {
            if (settled) return;
            settled = true;
            reject(error);
        };

        request.onupgradeneeded = () => {
            const database = request.result;

            if (!database.objectStoreNames.contains(STORE_NAME)) {
                database.createObjectStore(STORE_NAME, {
                    keyPath: 'userId',
                });
            }
        };

        request.onblocked = () => {
            fail(
                new RideDraftStorageError(
                    'blocked',
                    'Ride draft storage upgrade is blocked by another browser tab.',
                ),
            );
        };

        request.onerror = () => {
            fail(normalizeStorageError(request.error, 'open'));
        };

        request.onsuccess = () => {
            const database = request.result;

            if (settled) {
                database.close();
                return;
            }

            settled = true;
            databaseConnection = database;

            database.onversionchange = () => {
                database.close();

                if (databaseConnection === database) {
                    databaseConnection = null;
                }

                if (databaseOpening === opening) {
                    databaseOpening = null;
                }
            };

            resolve(database);
        };
    });

    databaseOpening = opening;

    void opening.catch(() => {
        if (databaseOpening === opening) {
            databaseOpening = null;
        }
    });

    return opening;
}

function isValidRideDraft(
    value: unknown,
    userId: number,
    now: number,
): value is RideDraft {
    if (typeof value !== 'object' || value === null) return false;

    const draft = value as Partial<RideDraft>;

    if (
        draft.userId !== userId ||
        typeof draft.clientRideId !== 'string' ||
        draft.clientRideId.length === 0 ||
        draft.clientRideId.length > 100 ||
        typeof draft.startedAt !== 'number' ||
        !Number.isFinite(draft.startedAt) ||
        draft.startedAt <= 0 ||
        draft.startedAt > MAX_RIDE_TIMESTAMP_MS ||
        (
            draft.stoppedAt !== null &&
            (
                typeof draft.stoppedAt !== 'number' ||
                !Number.isFinite(draft.stoppedAt)
            )
        ) ||
        typeof draft.updatedAt !== 'number' ||
        !Number.isFinite(draft.updatedAt) ||
        draft.updatedAt <= 0 ||
        draft.updatedAt > MAX_RIDE_TIMESTAMP_MS ||
        now - draft.updatedAt >= RIDE_DRAFT_TTL_MS ||
        typeof draft.title !== 'string' ||
        draft.title.length > 200 ||
        (
            draft.revision !== undefined &&
            (
                !Number.isSafeInteger(draft.revision) ||
                draft.revision < 0
            )
        ) ||
        !Array.isArray(draft.path) ||
        draft.path.length < 2 ||
        draft.path.length > MAX_TRACK_POINTS
    ) {
        return false;
    }

    if (
        draft.stoppedAt !== null &&
        (
            draft.stoppedAt < draft.startedAt ||
            draft.stoppedAt > MAX_RIDE_TIMESTAMP_MS ||
            draft.stoppedAt > Math.max(now, draft.updatedAt) + 60_000
        )
    ) {
        return false;
    }

    let previousTimestamp = draft.startedAt - 1;

    for (const point of draft.path) {
        if (!Array.isArray(point) || point.length !== 3) return false;

        const [latitude, longitude, timestamp] = point;

        if (
            typeof latitude !== 'number' ||
            typeof longitude !== 'number' ||
            typeof timestamp !== 'number' ||
            !Number.isFinite(latitude) ||
            !Number.isFinite(longitude) ||
            !Number.isFinite(timestamp) ||
            latitude < -90 ||
            latitude > 90 ||
            longitude < -180 ||
            longitude > 180 ||
            timestamp < draft.startedAt ||
            timestamp <= previousTimestamp ||
            timestamp > MAX_RIDE_TIMESTAMP_MS ||
            timestamp > Math.max(now, draft.updatedAt) + 60_000 ||
            (
                draft.stoppedAt !== null &&
                timestamp > draft.stoppedAt
            )
        ) {
            return false;
        }

        previousTimestamp = timestamp;
    }

    return true;
}

function shouldIgnoreIncomingDraft(
    existing: RideDraft,
    incoming: RideDraft,
): boolean {
    if (existing.startedAt > incoming.startedAt) return true;
    if (existing.startedAt < incoming.startedAt) return false;

    return (existing.revision ?? 0) > (incoming.revision ?? 0);
}

export async function saveRideDraft(
    input: RideDraftInput,
    canWrite: () => boolean = () => true,
): Promise<void> {
    if (!canWrite()) return;
    const now = Date.now();

    const draft: RideDraft = {
        ...input,
        revision: input.revision ?? 0,
        // Preserve the recording timeline if the system clock moved backwards.
        updatedAt: Math.max(now, input.startedAt, input.stoppedAt ?? 0, input.path.at(-1)?.[2] ?? 0),
    };

    if (!isValidRideDraft(draft, draft.userId, now)) {
        throw new RideDraftStorageError(
            'invalid',
            'Ride draft contains invalid or incomplete GPS data.',
        );
    }

    const database = await openDatabase();

    try {
        await new Promise<void>((resolve, reject) => {
            const transaction = database.transaction(
                STORE_NAME,
                'readwrite',
            );

            const store = transaction.objectStore(STORE_NAME);
            const request = store.get(draft.userId);

            request.onsuccess = () => {
                if (!canWrite()) return;
                const existing: unknown = request.result;

                if (isValidRideDraft(existing, draft.userId, Date.now())) {
                    if (existing.clientRideId !== draft.clientRideId) {
                        reject(new RideDraftStorageError(
                            'conflict',
                            'Another unsaved ride already occupies the local recovery slot.',
                        ));
                        transaction.abort();
                        return;
                    }
                    if (shouldIgnoreIncomingDraft(existing, draft)) return;
                }

                store.put(draft);
            };

            transaction.oncomplete = () => resolve();

            transaction.onerror = () => {
                reject(
                    normalizeStorageError(transaction.error, 'save'),
                );
            };

            transaction.onabort = () => {
                reject(
                    normalizeStorageError(transaction.error, 'save'),
                );
            };
        });
    } catch (error) {
        throw normalizeStorageError(error, 'save');
    }
}

/** Delete only the confirmed deleted account's recovery slot. */
export async function eraseAccountRideDraft(userId: number): Promise<void> {
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readwrite');
        transaction.objectStore(STORE_NAME).delete(userId);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(normalizeStorageError(transaction.error, 'delete'));
        transaction.onabort = () => reject(normalizeStorageError(transaction.error, 'delete'));
    });
}

export async function loadRideDraft(
    userId: number,
): Promise<RideDraft | null> {
    const database = await openDatabase();

    try {
        return await new Promise<RideDraft | null>((resolve, reject) => {
            const transaction = database.transaction(
                STORE_NAME,
                'readwrite',
            );

            const store = transaction.objectStore(STORE_NAME);
            const request = store.get(userId);

            let result: RideDraft | null = null;

            request.onsuccess = () => {
                const value: unknown = request.result;

                if (value === undefined) return;

                if (isValidRideDraft(value, userId, Date.now())) {
                    result = value;
                } else {
                    store.delete(userId);
                }
            };

            transaction.oncomplete = () => resolve(result);

            transaction.onerror = () => {
                reject(
                    normalizeStorageError(transaction.error, 'load'),
                );
            };

            transaction.onabort = () => {
                reject(
                    normalizeStorageError(transaction.error, 'load'),
                );
            };
        });
    } catch (error) {
        throw normalizeStorageError(error, 'load');
    }
}

export async function deleteRideDraft(
    userId: number,
    clientRideId: string,
): Promise<void> {
    const database = await openDatabase();

    try {
        await new Promise<void>((resolve, reject) => {
            const transaction = database.transaction(
                STORE_NAME,
                'readwrite',
            );

            const store = transaction.objectStore(STORE_NAME);
            const request = store.get(userId);

            request.onsuccess = () => {
                const existing = request.result as RideDraft | undefined;

                if (existing?.clientRideId === clientRideId) {
                    store.delete(userId);
                }
            };

            transaction.oncomplete = () => resolve();

            transaction.onerror = () => {
                reject(
                    normalizeStorageError(transaction.error, 'delete'),
                );
            };

            transaction.onabort = () => {
                reject(
                    normalizeStorageError(transaction.error, 'delete'),
                );
            };
        });
    } catch (error) {
        throw normalizeStorageError(error, 'delete');
    }
}