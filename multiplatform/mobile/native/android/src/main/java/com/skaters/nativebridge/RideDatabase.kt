package com.skaters.nativebridge

import android.content.ContentValues
import android.content.Context
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteDatabaseCorruptException
import java.io.Closeable
import java.io.File
import java.util.UUID

/** Native-only recording database. Requires exclusive process ownership. */
internal class RideDatabase private constructor(
    private val database: SQLiteDatabase,
    private val ownership: ProcessOwnership,
    private val cipher: RideDataCipher,
) : Closeable {
    companion object {
        private const val VERSION = 3
        private const val SCHEMA_ASSET = "skaters/recording/schema-v1.sql"
        private const val MIGRATION_ASSET = "skaters/recording/migrate-v1-v2.sql"

        fun open(context: Context, ownership: ProcessOwnership): RideDatabase {
            check(ownership.isHeld()) { "Native recording ownership unavailable" }
            val directory = File(context.noBackupFilesDir, "private-rides")
            check(directory.isDirectory || directory.mkdirs()) { "Ride storage unavailable" }
            val corruptionHandler = DatabaseErrorHandler {
                // Preserve the database and sidecars for explicit recovery.
                // Never invoke Android's default destructive corruption handler.
                throw SQLiteDatabaseCorruptException("Ride storage requires recovery")
            }
            val path = File(directory, "rides.sqlite3")
            if (!path.exists()) {
                check(listOf("-journal", "-wal", "-shm").none { File(path.path + it).exists() }) {
                    "Recording storage requires recovery"
                }
            }
            val database = SQLiteDatabase.openOrCreateDatabase(
                path.absolutePath,
                null,
                corruptionHandler,
            )
            try {
                database.setForeignKeyConstraintsEnabled(true)
                database.execSQL("PRAGMA synchronous=FULL")
                check(scalar(database, "PRAGMA synchronous") == 2L) { "Recording durability configuration unavailable" }
                val cipher = RideDataCipher.open(allowCreate = database.version < 3)
                database.execSQL("PRAGMA secure_delete=ON")
                migrate(context, database, cipher)
                return RideDatabase(database, ownership, cipher)
            } catch (error: Exception) {
                database.close()
                throw error
            }
        }

        private fun executeResource(context: Context, database: SQLiteDatabase, asset: String, expected: Int) {
            val schema = context.assets.open(asset).bufferedReader(Charsets.UTF_8).use { it.readText() }
            check(schema.length in 1..65536) { "Invalid recording schema" }
            val statements = schema.replace("\r\n", "\n").split("\n-- statement\n").map { it.trim() }
            check(statements.size == expected && statements.all { it.isNotEmpty() }) { "Invalid recording migration" }
            statements.forEach { database.execSQL(it) }
        }

        private fun columns(database: SQLiteDatabase, table: String): List<String> =
            database.rawQuery("PRAGMA table_info($table)", null).use { cursor ->
                val result = mutableListOf<String>()
                while (cursor.moveToNext()) result.add(cursor.getString(1))
                result
            }

        private fun validateColumns(database: SQLiteDatabase, encrypted: Boolean = false) {
            check(columns(database, "ride_drafts") == listOf(
                "ride_id", "credential_scope", "owner_account_uuid", "state", "started_at",
                "stopped_at", "stop_reason", "updated_at", "title", "frozen_payload", "revision",
            )) { "Unsupported recording draft schema" }
            check(columns(database, "ride_points") == listOf(
                *(if (encrypted) arrayOf("ride_id", "sequence", "encrypted_point", "recorded_at") else arrayOf("ride_id", "sequence", "latitude", "longitude", "accuracy", "recorded_at")),
            )) { "Unsupported recording point schema" }
        }

        private fun scalar(database: SQLiteDatabase, sql: String): Long = database.rawQuery(sql, null).use {
            check(it.moveToFirst()) { "Invalid recording storage result" }
            it.getLong(0)
        }

        private fun validateReferences(database: SQLiteDatabase) {
            check(scalar(database, "PRAGMA foreign_keys") == 1L) { "Recording foreign keys unavailable" }
            database.rawQuery("PRAGMA foreign_key_list(ride_points)", null).use {
                check(it.moveToFirst() && it.getString(2) == "ride_drafts" && it.getString(3) == "ride_id" &&
                    it.getString(4) == "ride_id" && it.getString(6) == "CASCADE" && !it.moveToNext()) {
                    "Invalid recording foreign-key schema"
                }
            }
            database.rawQuery("PRAGMA foreign_key_check", null).use {
                check(!it.moveToFirst()) { "Recording foreign-key integrity failure" }
            }
        }

        private fun migrate(context: Context, database: SQLiteDatabase, cipher: RideDataCipher) {
            database.beginTransaction()
            try {
                val version = database.version
                check(version in 0..VERSION) { "Unsupported recording database version" }
                if (version == 0) {
                    val hasObjects = database.rawQuery(
                        "SELECT name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND name != 'android_metadata' LIMIT 1", null,
                    ).use { it.moveToFirst() }
                    check(!hasObjects) { "Unrecognized recording database" }
                    executeResource(context, database, SCHEMA_ASSET, 6)
                }
                validateColumns(database, encrypted = version == 3)
                if (version < 2) {
                    validateReferences(database)
                    check(scalar(database, "SELECT COUNT(*) FROM (SELECT 1 FROM ride_drafts GROUP BY credential_scope, owner_account_uuid HAVING COUNT(*) > 1)") == 0L) {
                        "Unexpected version-1 recording inventory"
                    }
                    val draftCount = scalar(database, "SELECT COUNT(*) FROM ride_drafts")
                    val pointCount = scalar(database, "SELECT COUNT(*) FROM ride_points")
                    executeResource(context, database, MIGRATION_ASSET, 14)
                    validateColumns(database)
                    check(draftCount == scalar(database, "SELECT COUNT(*) FROM ride_drafts") &&
                        pointCount == scalar(database, "SELECT COUNT(*) FROM ride_points")) {
                        "Recording migration changed stored record counts"
                    }
                }
                if (version < 3) migrateEncryption(context, database, cipher)
                validateColumns(database, encrypted = true)
                validateReferences(database)
                check(scalar(database, "SELECT COUNT(*) FROM ride_drafts WHERE state = 'recording'") <= 1L) {
                    "Unexpected active recording inventory"
                }
                check(scalar(database, "SELECT COUNT(*) FROM (SELECT 1 FROM ride_drafts GROUP BY credential_scope, owner_account_uuid HAVING COUNT(*) > 10)") == 0L) {
                    "Unexpected recording inventory size"
                }
                check(scalar(database, "SELECT COUNT(*) FROM sqlite_master WHERE (type = 'index' AND name IN ('one_active_ride', 'ride_drafts_by_owner')) OR (type = 'trigger' AND name IN ('validate_ride_point_insert', 'immutable_ride_point', 'validate_ride_update', 'enforce_ride_draft_capacity'))") == 6L) {
                    "Incomplete recording schema"
                }
                database.version = VERSION
                database.setTransactionSuccessful()
            } finally {
                database.endTransaction()
            }
        }

        private fun migrateEncryption(context: Context, database: SQLiteDatabase, cipher: RideDataCipher) {
            val drafts = scalar(database, "SELECT COUNT(*) FROM ride_drafts")
            val points = scalar(database, "SELECT COUNT(*) FROM ride_points")
            check(drafts <= 100 && points <= 500000) { "Unexpected recording inventory" }
            executeResource(context, database, "skaters/recording/migrate-v2-v3-prepare.sql", 2)
            database.rawQuery("SELECT ride_id, title, frozen_payload FROM ride_drafts ORDER BY ride_id", null).use { rows ->
                while (rows.moveToNext()) {
                    val id = canonicalRideUuid(rows.getString(0))
                    val title = cipher.seal(id, "title", rows.getString(1))
                    val frozen = if (rows.isNull(2)) null else cipher.seal(id, "frozen", rows.getString(2))
                    database.execSQL("INSERT INTO ride_drafts_v3 (ride_id, credential_scope, owner_account_uuid, state, started_at, stopped_at, stop_reason, updated_at, title, frozen_payload, revision) SELECT ride_id, credential_scope, owner_account_uuid, state, started_at, stopped_at, stop_reason, updated_at, ?, ?, revision FROM ride_drafts WHERE ride_id = ?", arrayOf<Any?>(title, frozen, id))
                    database.rawQuery("SELECT sequence, latitude, longitude, accuracy, recorded_at FROM ride_points WHERE ride_id = ? ORDER BY sequence", arrayOf(id)).use { path ->
                        while (path.moveToNext()) {
                            val sequence = path.getInt(0)
                            val point = RidePoint(path.getDouble(1), path.getDouble(2), path.getDouble(3), path.getLong(4))
                            database.execSQL("INSERT INTO ride_points_v3 (ride_id, sequence, encrypted_point, recorded_at) VALUES (?, ?, ?, ?)", arrayOf<Any>(id, sequence, cipher.sealPoint(id, sequence, point), point.recordedAt))
                        }
                    }
                }
            }
            executeResource(context, database, "skaters/recording/migrate-v2-v3-finish.sql", 10)
            check(scalar(database, "SELECT COUNT(*) FROM ride_drafts") == drafts && scalar(database, "SELECT COUNT(*) FROM ride_points") == points) { "Recording encryption migration changed record counts" }
        }
    }

    /** Call once during trusted process startup, before any GPS recorder starts. */
    @Synchronized
    fun recoverInterrupted() {
        check(ownership.isHeld() && database.isOpen) { "Ride storage unavailable" }
        val now = System.currentTimeMillis()
        require(now > 0) { "Invalid system clock" }
        database.beginTransaction()
        try {
            database.execSQL(
                """
                UPDATE ride_drafts
                SET state = 'stopped',
                    stop_reason = 'process_interrupted',
                    stopped_at = COALESCE((SELECT MAX(recorded_at) FROM ride_points WHERE ride_id = ride_drafts.ride_id), started_at),
                    updated_at = MAX(updated_at, ?, COALESCE((SELECT MAX(recorded_at) FROM ride_points WHERE ride_id = ride_drafts.ride_id), started_at)),
                    revision = revision + 1
                WHERE state = 'recording'
                """.trimIndent(),
                arrayOf<Any>(now),
            )
            database.setTransactionSuccessful()
        } finally {
            database.endTransaction()
        }
    }

    private class DraftHeader(
        val rideId: String,
        val startedAt: Long,
        val stoppedAt: Long?,
        val stopReason: RideStopReason?,
        val updatedAt: Long,
        val title: String,
        val revision: Long,
        val frozenPayload: String?,
    )

    private class TrackCache(
        val rideId: String,
        var revision: Long,
        val points: MutableList<RidePoint>,
        var distance: Double,
    )

    private var activeTrack: TrackCache? = null

    private fun <T> transaction(operation: () -> T): T {
        check(ownership.isHeld() && database.isOpen) { "Ride storage unavailable" }
        database.beginTransaction()
        try {
            val result = operation()
            database.setTransactionSuccessful()
            return result
        } finally {
            database.endTransaction()
        }
    }

    private fun header(owner: RideOwner, rideId: String? = null): DraftHeader? = database.rawQuery(
        "SELECT ride_id, started_at, stopped_at, stop_reason, updated_at, title, revision, frozen_payload FROM ride_drafts WHERE credential_scope = ? AND owner_account_uuid = ?" +
            (if (rideId != null) " AND ride_id = ? LIMIT 2" else
                " ORDER BY (state = 'recording') DESC, started_at DESC, ride_id LIMIT 1"),
        arrayOf(owner.credentialScope, owner.accountUuid) + listOfNotNull(rideId),
    ).use { cursor ->
        if (!cursor.moveToFirst()) return@use null
        val result = DraftHeader(
            canonicalRideUuid(cursor.getString(0)),
            cursor.getLong(1),
            if (cursor.isNull(2)) null else cursor.getLong(2),
            if (cursor.isNull(3)) null else RideStopReason.entries.single { it.storedValue == cursor.getString(3) },
            cursor.getLong(4),
            cipher.open(cursor.getString(0), "title", cursor.getString(5)),
            cursor.getLong(6),
            if (cursor.isNull(7)) null else cipher.open(cursor.getString(0), "frozen", cursor.getString(7)),
        )
        check(!cursor.moveToNext()) { "Unexpected duplicate recording drafts" }
        check(result.startedAt > 0 && result.updatedAt >= result.startedAt &&
            result.revision in 0L..9007199254740991L &&
            (result.stoppedAt == null) == (result.stopReason == null) &&
            (result.stoppedAt == null || result.stoppedAt in result.startedAt..result.updatedAt) &&
            (result.frozenPayload == null || result.stoppedAt != null)) { "Invalid stored recording header" }
        RideUpload.validateTitle(result.title)
        result
    }

    private fun points(rideId: String): MutableList<RidePoint> = database.rawQuery(
        "SELECT sequence, encrypted_point, recorded_at FROM ride_points WHERE ride_id = ? ORDER BY sequence LIMIT ${RideTrackValidation.MAX_POINTS + 1}",
        arrayOf(rideId),
    ).use { cursor ->
        val result = mutableListOf<RidePoint>()
        while (cursor.moveToNext()) {
            check(result.size < RideTrackValidation.MAX_POINTS && cursor.getInt(0) == result.size) {
                "Invalid stored recording sequence"
            }
            val point = cipher.openPoint(rideId, cursor.getInt(0), cursor.getLong(2), cursor.getString(1))
            check(point.isValid() && (result.lastOrNull()?.recordedAt ?: 0L) < point.recordedAt) {
                "Invalid stored recording point"
            }
            result.add(point)
        }
        result
    }

    private fun snapshot(header: DraftHeader): RideDraft = RideDraft(
        header.rideId, header.startedAt, header.stoppedAt, header.stopReason,
        header.updatedAt, header.title, header.revision, points(header.rideId),
        header.frozenPayload != null,
    )

    data class DraftSummary(
        val rideId: String,
        val startedAt: Long,
        val stoppedAt: Long?,
        val revision: Long,
        val title: String,
        val uploadFrozen: Boolean,
        val pointCount: Int,
    )

    data class Inventory(val drafts: List<DraftSummary>, val canStart: Boolean)

    /** Read bounded metadata without materializing GPS paths or frozen upload bodies. */
    @Synchronized
    fun inventory(owner: RideOwner): Inventory = transaction {
        val drafts = database.rawQuery(
            """
            SELECT d.ride_id, d.started_at, d.stopped_at, d.revision, d.title,
                   d.frozen_payload IS NOT NULL,
                   (SELECT COUNT(*) FROM ride_points p WHERE p.ride_id = d.ride_id)
            FROM ride_drafts d
            WHERE d.credential_scope = ? AND d.owner_account_uuid = ?
            ORDER BY (d.state = 'recording') DESC, d.started_at DESC, d.ride_id
            LIMIT 11
            """.trimIndent(),
            arrayOf(owner.credentialScope, owner.accountUuid),
        ).use { cursor ->
            val result = mutableListOf<DraftSummary>()
            while (cursor.moveToNext()) {
                check(result.size < 10) { "Unexpected recording inventory size" }
                val summary = DraftSummary(
                    canonicalRideUuid(cursor.getString(0)),
                    cursor.getLong(1),
                    if (cursor.isNull(2)) null else cursor.getLong(2),
                    cursor.getLong(3),
                    cipher.open(cursor.getString(0), "title", cursor.getString(4)),
                    cursor.getInt(5) == 1,
                    cursor.getInt(6),
                )
                RideUpload.validateTitle(summary.title)
                check(summary.startedAt > 0 && summary.revision in 0L..9007199254740991L &&
                    (summary.stoppedAt == null || summary.stoppedAt >= summary.startedAt) &&
                    summary.pointCount in 0..RideTrackValidation.MAX_POINTS &&
                    (!summary.uploadFrozen || (summary.stoppedAt != null && summary.stoppedAt > summary.startedAt && summary.pointCount >= 2)) &&
                    (summary.stoppedAt != null || summary.pointCount < RideTrackValidation.MAX_POINTS)) { "Invalid recording summary" }
                result.add(summary)
            }
            result.toList()
        }
        val active = database.rawQuery("SELECT 1 FROM ride_drafts WHERE state = 'recording' LIMIT 1", null).use { it.moveToFirst() }
        val canStart = when (database.version) {
            1 -> !active && drafts.isEmpty()
            2, 3 -> !active && drafts.size < 10 && database.rawQuery("SELECT COUNT(*) FROM ride_drafts", null).use {
                check(it.moveToFirst())
                it.getLong(0) < 100L
            }
            else -> error("Unsupported recording database version")
        }
        Inventory(drafts, canStart)
    }

    @Synchronized
    fun load(owner: RideOwner, rideId: String? = null): RideDraft? = transaction {
        if (rideId != null) canonicalRideUuid(rideId)
        header(owner, rideId)?.let(::snapshot)
    }

    /** Compare both identity and revision before materializing private GPS samples. */
    @Synchronized
    fun loadIfChanged(owner: RideOwner, rideId: String, revision: Long): Pair<Boolean, RideDraft?> = transaction {
        val current = header(owner)
        when {
            current == null -> Pair(false, null)
            current.rideId == rideId && current.revision == revision -> Pair(true, null)
            else -> Pair(false, snapshot(current))
        }
    }

    @Synchronized
    fun start(owner: RideOwner): RideDraft {
        val draft = transaction {
            // The schema enforces installation-wide recording exclusivity and draft quotas.
            check(database.version == VERSION) { "Unsupported recording database version" }
            val now = System.currentTimeMillis()
            require(now > 0) { "Invalid recording clock" }
            val rideId = UUID.randomUUID().toString()
            val values = ContentValues().apply {
                put("ride_id", rideId)
                put("credential_scope", owner.credentialScope)
                put("owner_account_uuid", owner.accountUuid)
                put("state", "recording")
                put("started_at", now)
                put("updated_at", now)
                put("title", cipher.seal(rideId, "title", ""))
            }
            database.insertOrThrow("ride_drafts", null, values)
            snapshot(header(owner, rideId) ?: error("Recording initialization failed"))
        }
        activeTrack = TrackCache(draft.rideId, draft.revision, mutableListOf(), 0.0)
        return draft
    }

    private fun cacheFor(header: DraftHeader): TrackCache {
        activeTrack?.let {
            if (it.rideId == header.rideId && it.revision == header.revision) return it
        }
        val path = points(header.rideId)
        var distance = 0.0
        for (index in 1 until path.size) {
            distance += RideTrackValidation.distance(path[index - 1], path[index])
        }
        return TrackCache(header.rideId, header.revision, path, distance)
    }

    /** Internal GPS entry point, not a JavaScript-callable sample ingestion API. */
    @Synchronized
    fun append(owner: RideOwner, rideId: String, point: RidePoint): AppendRideResult {
        canonicalRideUuid(rideId)
        var committedCache: TrackCache? = null
        var committedSegment = 0.0
        val result = transaction {
            val current = header(owner, rideId) ?: error("Recording unavailable")
            check(current.rideId == rideId && current.stoppedAt == null) { "Recording is not active" }
            val now = System.currentTimeMillis()
            check(now >= current.startedAt) { "Recording clock changed" }
            if (!point.isValid() || point.recordedAt < current.startedAt || point.recordedAt > now ||
                now - point.recordedAt >= 15000L) return@transaction AppendRideResult.REJECTED_SAMPLE
            val cache = cacheFor(current)
            check(cache.points.size < RideTrackValidation.MAX_POINTS) { "Recording point limit reached" }
            val segment = RideTrackValidation.acceptedSegment(cache.points, point, cache.distance)
                ?: return@transaction AppendRideResult.REJECTED_SAMPLE
            val values = ContentValues().apply {
                put("ride_id", rideId)
                put("sequence", cache.points.size)
                put("encrypted_point", cipher.sealPoint(rideId, cache.points.size, point))
                put("recorded_at", point.recordedAt)
            }
            database.insertOrThrow("ride_points", null, values)
            val reachedLimit = cache.points.size + 1 == RideTrackValidation.MAX_POINTS
            val changes = ContentValues().apply {
                put("updated_at", maxOf(current.updatedAt, now))
                put("revision", Math.addExact(current.revision, 1L))
                if (reachedLimit) {
                    put("state", "stopped")
                    put("stopped_at", point.recordedAt)
                    put("stop_reason", RideStopReason.POINT_LIMIT.storedValue)
                }
            }
            val updated = database.update(
                "ride_drafts", changes,
                "ride_id = ? AND credential_scope = ? AND owner_account_uuid = ? AND revision = ? AND state = 'recording'",
                arrayOf(rideId, owner.credentialScope, owner.accountUuid, current.revision.toString()),
            )
            check(updated == 1) { "Recording changed unexpectedly" }
            committedCache = cache
            committedSegment = segment
            if (reachedLimit) AppendRideResult.POINT_LIMIT else AppendRideResult.ACCEPTED
        }
        // Update the in-memory cache only after SQLite confirms the commit.
        if (result == AppendRideResult.POINT_LIMIT) {
            activeTrack = null
        } else if (result == AppendRideResult.ACCEPTED) {
            val cache = checkNotNull(committedCache)
            cache.points.add(point)
            cache.distance += committedSegment
            cache.revision++
            activeTrack = cache
        }
        return result
    }

    @Synchronized
    fun stop(owner: RideOwner, rideId: String, reason: RideStopReason): RideDraft {
        canonicalRideUuid(rideId)
        val draft = transaction {
            val current = header(owner, rideId) ?: error("Recording unavailable")
            check(current.rideId == rideId) { "Recording changed unexpectedly" }
            if (current.stoppedAt != null) return@transaction snapshot(current)
            val endedAt = points(rideId).lastOrNull()?.recordedAt ?: current.startedAt
            val changes = ContentValues().apply {
                put("state", "stopped")
                put("stopped_at", endedAt)
                put("stop_reason", reason.storedValue)
                put("updated_at", maxOf(current.updatedAt, endedAt, System.currentTimeMillis()))
                put("revision", Math.addExact(current.revision, 1L))
            }
            val updated = database.update(
                "ride_drafts", changes,
                "ride_id = ? AND credential_scope = ? AND owner_account_uuid = ? AND revision = ? AND state = 'recording'",
                arrayOf(rideId, owner.credentialScope, owner.accountUuid, current.revision.toString()),
            )
            check(updated == 1) { "Recording changed unexpectedly" }
            snapshot(header(owner, rideId) ?: error("Recording unavailable"))
        }
        if (activeTrack?.rideId == rideId) activeTrack = null
        return draft
    }

    /** Commit the exact upload body before any network dispatch. */
    @Synchronized
    fun freezeUpload(owner: RideOwner, rideId: String, revision: Long, title: String): FrozenRideUpload = transaction {
        canonicalRideUuid(rideId)
        RideUpload.validateTitle(title)
        val current = header(owner, rideId) ?: error("Recording unavailable")
        check(current.rideId == rideId && current.revision == revision && current.stoppedAt != null) {
            "Recording changed; reload before uploading"
        }
        current.frozenPayload?.let { payload ->
            check(current.title == title) { "Upload title is already frozen" }
            check(payload.toByteArray(Charsets.UTF_8).size <= 512 * 1024)
            check(org.json.JSONObject(payload).getString("client_ride_id") == rideId)
            return@transaction FrozenRideUpload(rideId, current.revision, payload)
        }
        val payload = RideUpload.encode(snapshot(current), title)
        val nextRevision = Math.addExact(current.revision, 1L)
        val changes = ContentValues().apply {
            put("title", cipher.seal(rideId, "title", title))
            put("frozen_payload", cipher.seal(rideId, "frozen", payload))
            put("revision", nextRevision)
            put("updated_at", maxOf(current.updatedAt, System.currentTimeMillis()))
        }
        val updated = database.update(
            "ride_drafts", changes,
            "ride_id = ? AND credential_scope = ? AND owner_account_uuid = ? AND revision = ? AND state = 'stopped' AND frozen_payload IS NULL",
            arrayOf(rideId, owner.credentialScope, owner.accountUuid, revision.toString()),
        )
        check(updated == 1) { "Recording changed unexpectedly" }
        FrozenRideUpload(rideId, nextRevision, payload)
    }

    /** Call only after native verification of a successful server response. */
    @Synchronized
    fun acknowledgeUpload(owner: RideOwner, upload: FrozenRideUpload) {
        transaction {
            val current = header(owner, upload.rideId) ?: error("Recording unavailable")
            check(current.rideId == upload.rideId && current.revision == upload.revision &&
                current.stoppedAt != null && current.frozenPayload == upload.body) { "Recording changed unexpectedly" }
            val removed = database.delete(
                "ride_drafts",
                "ride_id = ? AND credential_scope = ? AND owner_account_uuid = ? AND revision = ? AND state = 'stopped'",
                arrayOf(upload.rideId, owner.credentialScope, owner.accountUuid, upload.revision.toString()),
            )
            check(removed == 1) { "Recording acknowledgement failed" }
        }
    }

    /** Called only after confirmed server account deletion, using native-owned identity. */
    @Synchronized
    fun eraseAccountDrafts(owner: RideOwner) {
        transaction {
            database.delete(
                "ride_drafts",
                "credential_scope = ? AND owner_account_uuid = ?",
                arrayOf(owner.credentialScope, owner.accountUuid),
            )
        }
    }

    /** Explicit discard only; never used automatically after a failed upload. */
    @Synchronized
    fun discard(owner: RideOwner, rideId: String, revision: Long) {
        canonicalRideUuid(rideId)
        transaction {
            val removed = database.delete(
                "ride_drafts",
                "ride_id = ? AND credential_scope = ? AND owner_account_uuid = ? AND revision = ? AND state = 'stopped'",
                arrayOf(rideId, owner.credentialScope, owner.accountUuid, revision.toString()),
            )
            check(removed == 1) { "Recording changed; reload before discarding" }
        }
    }

    @Synchronized
    override fun close() {
        activeTrack = null;
        database.close()
    }
}
