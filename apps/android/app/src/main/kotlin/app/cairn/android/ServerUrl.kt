package app.cairn.android

import java.net.URI

/**
 * Turns what the user typed into a server base URL: adds https:// when no scheme is given and
 * drops any path and trailing slash. Returns null if it isn't a usable http(s) URL.
 * Mirrors apps/web/src/server-url.ts.
 */
fun normalizeServerUrl(input: String): String? {
    val trimmed = input.trim()
    if (trimmed.isEmpty()) return null
    val withScheme = if (Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://").containsMatchIn(trimmed)) trimmed else "https://$trimmed"
    val uri = try {
        URI(withScheme)
    } catch (_: Exception) {
        return null
    }
    val scheme = uri.scheme?.lowercase() ?: return null
    if (scheme != "https" && scheme != "http") return null
    val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
    val port = if (uri.port == -1) "" else ":${uri.port}"
    return "$scheme://$host$port"
}

/** The server's address as it's typed on a device: without a scheme it's https. */
fun addressToType(serverUrl: String): String = serverUrl.removePrefix("https://")

/** The address is a tailnet's, so away from home it takes Tailscale to reach it. */
fun viaTailscale(serverUrl: String?): Boolean = serverUrl != null && URI(serverUrl).host.orEmpty().endsWith(".ts.net")
