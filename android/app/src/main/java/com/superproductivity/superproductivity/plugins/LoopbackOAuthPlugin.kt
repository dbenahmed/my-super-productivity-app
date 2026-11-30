package com.superproductivity.superproductivity.plugins

import android.net.Uri
import android.util.Log
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicReference

/**
 * Localhost loopback OAuth receiver for Android Chrome Custom Tabs.
 * Allows Google "Desktop app" OAuth Client IDs (which permit any `http://127.0.0.1:<port>`
 * redirect URI) to work identically across Electron Desktop and Android.
 */
@CapacitorPlugin(name = "LoopbackOAuth")
class LoopbackOAuthPlugin : Plugin() {
    companion object {
        private const val TAG = "LoopbackOAuthPlugin"
        private const val ACCEPT_TIMEOUT_MS = 180_000
    }

    private val activeServer = AtomicReference<ServerSocket?>(null)

    @PluginMethod
    fun prepare(call: PluginCall) {
        closeActiveServer()
        try {
            val server = ServerSocket(0, 2, InetAddress.getByName("127.0.0.1")).apply {
                soTimeout = ACCEPT_TIMEOUT_MS
            }
            activeServer.set(server)
            val port = server.localPort

            Thread({
                listenForOAuthCallback(server)
            }, "loopback-oauth-$port").apply {
                isDaemon = true
                start()
            }

            call.resolve(JSObject().apply {
                put("port", port)
            })
        } catch (e: Exception) {
            closeActiveServer()
            call.reject("Failed to start loopback OAuth server: ${e.message}")
        }
    }

    @PluginMethod
    fun cancel(call: PluginCall) {
        closeActiveServer()
        call.resolve()
    }

    override fun handleOnDestroy() {
        closeActiveServer()
        super.handleOnDestroy()
    }

    private fun closeActiveServer() {
        val server = activeServer.getAndSet(null) ?: return
        try {
            server.close()
        } catch (_: Exception) {
        }
    }

    private fun listenForOAuthCallback(server: ServerSocket) {
        try {
            while (!server.isClosed && activeServer.get() === server) {
                val client = try {
                    server.accept()
                } catch (_: SocketTimeoutException) {
                    break
                }

                var handledOAuth = false
                try {
                    client.soTimeout = 5_000
                    val reader = BufferedReader(InputStreamReader(client.getInputStream(), StandardCharsets.UTF_8))
                    val requestLine = reader.readLine()?.trim() ?: ""
                    if (requestLine.isEmpty()) {
                        continue
                    }

                    val requestParts = requestLine.split(" ")
                    val method = requestParts.getOrNull(0)?.uppercase() ?: ""
                    val rawPath = requestParts.getOrNull(1) ?: "/"

                    if (method == "HEAD" || rawPath == "/favicon.ico") {
                        val response = "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n"
                        client.getOutputStream().write(response.toByteArray(StandardCharsets.UTF_8))
                        client.getOutputStream().flush()
                        continue
                    }

                    val uri = Uri.parse("http://127.0.0.1$rawPath")
                    val code = uri.getQueryParameter("code")
                    val error = uri.getQueryParameter("error")
                    val errorDescription = uri.getQueryParameter("error_description")
                    val state = uri.getQueryParameter("state")

                    if (code.isNullOrEmpty() && error.isNullOrEmpty()) {
                        val response = "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n"
                        client.getOutputStream().write(response.toByteArray(StandardCharsets.UTF_8))
                        client.getOutputStream().flush()
                        continue
                    }

                    val payload = JSObject().apply {
                        if (code != null) put("code", code)
                        if (error != null) put("error", error)
                        if (errorDescription != null) put("error_description", errorDescription)
                        if (state != null) put("state", state)
                    }
                    notifyListeners("oauthCallback", payload)
                    handledOAuth = true

                    val querySuffix = uri.encodedQuery?.let { "?$it" } ?: ""
                    val appDeepLink = "com.super-productivity.app://oauth-callback/googledrive$querySuffix"
                    val html = """
                        <!doctype html>
                        <html>
                        <head>
                          <meta charset="utf-8">
                          <meta http-equiv="refresh" content="0;url=$appDeepLink">
                          <title>Authentication Complete</title>
                        </head>
                        <body style="font-family:sans-serif;text-align:center;padding:32px;background:#141414;color:#eee">
                          <h2>Google sign-in received</h2>
                          <p>You can close this browser tab and return to Super Productivity.</p>
                          <p><a href="$appDeepLink" style="color:#6c9bff;font-size:16px">Return to Super Productivity</a></p>
                          <script>window.location.replace("$appDeepLink");</script>
                        </body>
                        </html>
                    """.trimIndent()
                    val htmlBytes = html.toByteArray(StandardCharsets.UTF_8)
                    val httpResponse = buildString {
                        append("HTTP/1.1 200 OK\r\n")
                        append("Content-Type: text/html; charset=utf-8\r\n")
                        append("Content-Length: ${htmlBytes.size}\r\n")
                        append("Cache-Control: no-store\r\n")
                        append("Connection: close\r\n\r\n")
                    }.toByteArray(StandardCharsets.UTF_8)

                    client.getOutputStream().apply {
                        write(httpResponse)
                        write(htmlBytes)
                        flush()
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "Error handling loopback OAuth HTTP connection: ${e.message}")
                } finally {
                    try {
                        client.close()
                    } catch (_: Exception) {
                    }
                }

                if (handledOAuth) {
                    break
                }
            }
        } catch (e: Exception) {
            if (!server.isClosed) {
                Log.w(TAG, "Loopback OAuth server stopped: ${e.message}")
            }
        } finally {
            if (activeServer.get() === server) {
                activeServer.set(null)
            }
            try {
                server.close()
            } catch (_: Exception) {
            }
        }
    }
}
