package com.skaters.nativebridge

internal enum class SessionPolicy {
    PUBLIC, ESTABLISH, BOOTSTRAP, BOUND, REFRESH, END
}

internal object RequestPolicy {
    private data class Rule(
        val methods: Set<String>,
        val path: Regex,
        val policy: SessionPolicy,
        val queryAllowed: Boolean = false,
        val meetupRoute: Boolean = false,
    )

    private fun rule(methods: String, path: String, policy: SessionPolicy = SessionPolicy.BOUND,
                     query: Boolean = false, meetupRoute: Boolean = false) =
        Rule(methods.split('|').toSet(), Regex("/api/$path"), policy, query, meetupRoute)

    private val id = "([0-9]+)"
    private val rules = listOf(
        rule("GET", "capabilities", SessionPolicy.PUBLIC),
        rule("POST", "auth/(?:login|register)", SessionPolicy.ESTABLISH),
        rule("POST", "auth/password-reset/(?:request|confirm)", SessionPolicy.PUBLIC),
        rule("GET", "users/me", SessionPolicy.BOOTSTRAP),
        rule("GET", "users/session"),
        rule("POST", "users/me/(?:delete|export)"),
        rule("POST", "auth/refresh", SessionPolicy.REFRESH),
        rule("POST", "auth/logout", SessionPolicy.END),
        rule("POST", "auth/(?:logout-all|change-password|reauthenticate)"),
        rule("GET", "auth/(?:email-verification|email-change)/status"),
        rule("POST", "auth/(?:email-verification|email-change)/(?:request|confirm)"),
        rule("GET", "admin/skateparks/(?:pending|corrections)", query = true),
        rule("POST", "admin/skateparks/corrections/$id/resolve"),
        rule("DELETE", "admin/skateparks/$id/pending"),
        rule("PATCH", "admin/skateparks/$id/status"),
        rule("GET", "friends/(?:blocks)?", query = true),
        rule("PUT", "friends/(?:accept|blocks)/$id"),
        rule("POST", "friends/reports/$id"),
        rule("DELETE", "friends/(?:blocks|friendship|request)/$id"),
        rule("POST", "friends/request"),
        rule("DELETE", "friends/request/$id/cancel"),
        rule("GET", "guardians", query = true),
        rule("POST", "guardians/(?:check-in|claim|confirm|invite)"),
        rule("DELETE", "guardians/$id"),
        rule("POST|DELETE", "location/share/$id"),
        rule("GET", "location/share/$id/revision"),
        rule("GET", "location/viewers", query = true),
        rule("GET|PUT|DELETE", "meetups/$id"),
        rule("GET", "meetups/$id/revision"),
        rule("POST", "meetups/$id/route", query = true, meetupRoute = true),
        rule("GET", "rides", query = true),
        rule("POST", "rides"),
        rule("GET", "rides/$id"),
        rule("PATCH", "rides/$id"),
        rule("DELETE", "rides/$id"),
        rule("GET", "skateparks/", SessionPolicy.PUBLIC, query = true),
        rule("GET", "skateparks/countries", SessionPolicy.PUBLIC),
        rule("GET", "skateparks/(?:search|clusters)", SessionPolicy.PUBLIC, query = true),
        rule("GET", "skateparks/$id", SessionPolicy.PUBLIC),
        rule("POST", "skateparks/"),
        rule("POST", "skateparks/$id/(?:checkin|route|corrections)"),
        rule("GET", "skateparks/$id/checkins", query = true),
        rule("DELETE", "skateparks/checkins/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"),
        rule("PUT", "users/me"),
        rule("GET", "users/me/(?:favorite-parks|logbook|park-activity)", query = true),
        rule("PUT|DELETE", "users/me/favorite-parks/$id"),
    )

    private fun validQuery(query: String): Boolean {
        if (query.isEmpty()) return false
        var index = 0
        while (index < query.length) {
            if (query[index] == '%') {
                if (index + 2 >= query.length ||
                    query[index + 1] !in "0123456789abcdefABCDEF" ||
                    query[index + 2] !in "0123456789abcdefABCDEF") return false
                index += 3
            } else index++
        }
        return true
    }

    fun authorize(method: String, target: String): SessionPolicy {
        require(target.length <= 4096 && target.startsWith("/api/") &&
            target.all { it.code in 33..126 && it != '\\' && it != '#' }) { "Invalid API destination" }
        val separator = target.indexOf('?')
        val path = if (separator < 0) target else target.substring(0, separator)
        val query = if (separator < 0) null else target.substring(separator + 1)
        require('%' !in path && ';' !in path && path.split('/').none { it == "." || it == ".." }) {
            "Invalid API path"
        }
        for (rule in rules) {
            if (method !in rule.methods) continue
            val match = rule.path.matchEntire(path) ?: continue
            if (match.groupValues.drop(1).any { (it.toLongOrNull() ?: 0L) <= 0L }) continue
            if (query != null) require(rule.queryAllowed && validQuery(query)) { "Invalid API query" }
            if (rule.meetupRoute) require(query == "pin=own" || query == "pin=friend") { "Invalid meetup route query" }
            return rule.policy
        }
        throw IllegalArgumentException("API operation is not permitted")
    }

    fun invalidatesSession(path: String): Boolean = path in setOf(
        "/api/auth/logout", "/api/auth/logout-all", "/api/auth/change-password", "/api/users/me/delete",
    )

    fun requiresShareRevision(method: String, path: String): Boolean =
        (method == "POST" && path.startsWith("/api/location/share/")) ||
        (method == "PUT" && path.startsWith("/api/meetups/"))
}
