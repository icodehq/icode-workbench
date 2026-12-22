package expo.modules.icodetransport

import android.os.Handler
import android.os.Looper
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.Collections
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.X509TrustManager

private class PinnedTrustManager(fingerprint: String) : X509TrustManager {
  private val expected = fingerprint.lowercase().removePrefix("sha256:")

  override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit

  override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
    val leaf = chain?.firstOrNull() ?: throw SSLException("missing server certificate")
    val digest = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
    val actual = digest.joinToString("") { "%02x".format(it) }
    if (actual != expected) {
      throw SSLPeerUnverifiedException("certificate fingerprint mismatch")
    }
  }

  override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

private fun pinnedClient(fingerprint: String): OkHttpClient {
  val trustManager = PinnedTrustManager(fingerprint)
  val sslContext = SSLContext.getInstance("TLS")
  sslContext.init(null, arrayOf(trustManager), SecureRandom())
  return OkHttpClient.Builder()
    .sslSocketFactory(sslContext.socketFactory, trustManager)
    .hostnameVerifier { _, _ -> true }
    .build()
}

class IcodeTransportModule : Module() {
  private val sockets = Collections.synchronizedMap(mutableMapOf<String, WebSocket>())

  private fun emit(event: Map<String, Any?>) {
    Handler(Looper.getMainLooper()).post {
      sendEvent("onSocketEvent", event)
    }
  }

  private fun forgetSocket(id: String, socket: WebSocket) {
    val current = sockets[id]
    if (current === socket) {
      sockets.remove(id)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("IcodeTransport")
    Events("onSocketEvent")

    AsyncFunction("request") { params: Map<String, Any?>, promise: Promise ->
      Thread {
        try {
          val rawUrl = params["url"] as? String
          val fingerprint = params["fingerprint"] as? String
          if (rawUrl.isNullOrBlank() || fingerprint.isNullOrBlank()) {
            promise.reject("ERR_INVALID_REQUEST", "url and fingerprint are required", null)
            return@Thread
          }
          val method = (params["method"] as? String) ?: "GET"
          val timeoutMs = (params["timeoutMs"] as? Number)?.toLong() ?: 15000L
          @Suppress("UNCHECKED_CAST")
          val headers = (params["headers"] as? Map<String, String>) ?: emptyMap()
          val body = params["body"] as? String
          val bodyBase64 = params["bodyBase64"] as? String
          val responseEncoding = params["responseEncoding"] as? String

          val client = pinnedClient(fingerprint).newBuilder()
            .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
            .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
            .writeTimeout(timeoutMs, TimeUnit.MILLISECONDS)
            .build()

          val builder = Request.Builder().url(rawUrl)
          for ((name, value) in headers) {
            builder.header(name, value)
          }
          val contentType = headers.entries.firstOrNull { it.key.equals("content-type", ignoreCase = true) }?.value
            ?.toMediaType() ?: "application/json".toMediaType()
          if (method == "GET" || method == "HEAD") {
            builder.method(method, null)
          } else if (bodyBase64 != null) {
            builder.method(method, Base64.decode(bodyBase64, Base64.NO_WRAP).toRequestBody(contentType))
          } else if (body != null) {
            builder.method(method, body.toRequestBody(contentType))
          } else {
            // OkHttp rejects a null body for POST/PATCH/PUT ("method POST must
            // have a request body"), so bodyless action endpoints such as read,
            // acknowledge, cancel, and queue resume need an explicit empty body.
            builder.method(method, ByteArray(0).toRequestBody(contentType))
          }
          client.newCall(builder.build()).execute().use { response ->
            val responseHeaders = mutableMapOf<String, String>()
            for (name in response.headers.names()) {
              responseHeaders[name] = response.header(name) ?: ""
            }
            val bytes = response.body?.bytes() ?: ByteArray(0)
            val payload = mutableMapOf<String, Any?>(
              "status" to response.code,
              "headers" to responseHeaders,
              "body" to String(bytes, Charsets.UTF_8),
            )
            if (responseEncoding == "base64") {
              payload["bodyBase64"] = Base64.encodeToString(bytes, Base64.NO_WRAP)
            }
            promise.resolve(payload)
          }
        } catch (error: Throwable) {
          promise.reject("ERR_NETWORK", error.message ?: "network request failed", error)
        }
      }.start()
    }

    AsyncFunction("openSocket") { params: Map<String, Any?>, promise: Promise ->
      val id = params["id"] as? String
      val rawUrl = params["url"] as? String
      val fingerprint = params["fingerprint"] as? String
      if (id.isNullOrBlank() || rawUrl.isNullOrBlank() || fingerprint.isNullOrBlank()) {
        promise.reject("ERR_INVALID_REQUEST", "id, url and fingerprint are required", null)
        return@AsyncFunction
      }
      @Suppress("UNCHECKED_CAST")
      val headers = (params["headers"] as? Map<String, String>) ?: emptyMap()
      try {
        val client = pinnedClient(fingerprint).newBuilder()
          .connectTimeout(15, TimeUnit.SECONDS)
          .readTimeout(0, TimeUnit.MILLISECONDS)
          .pingInterval(20, TimeUnit.SECONDS)
          .build()
        val builder = Request.Builder().url(rawUrl)
        for ((name, value) in headers) {
          builder.header(name, value)
        }
        val listener = object : WebSocketListener() {
          override fun onOpen(webSocket: WebSocket, response: Response) {
            emit(mapOf("id" to id, "type" to "open"))
          }

          override fun onMessage(webSocket: WebSocket, text: String) {
            emit(mapOf("id" to id, "type" to "message", "data" to text))
          }

          override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
          }

          override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            forgetSocket(id, webSocket)
            emit(mapOf("id" to id, "type" to "close", "code" to code, "reason" to reason))
          }

          override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            forgetSocket(id, webSocket)
            emit(mapOf("id" to id, "type" to "error", "message" to (t.message ?: "socket connection failed")))
            emit(mapOf("id" to id, "type" to "close"))
          }
        }
        val socket = client.newWebSocket(builder.build(), listener)
        val previous = sockets.put(id, socket)
        if (previous !== socket) {
          previous?.cancel()
        }
        promise.resolve(id)
      } catch (error: Throwable) {
        promise.reject("ERR_SOCKET", error.message ?: "socket connection failed", error)
      }
    }

    AsyncFunction("sendSocket") { params: Map<String, Any?>, promise: Promise ->
      val id = params["id"] as? String
      val text = params["text"] as? String
      val socket = if (id != null) sockets[id] else null
      if (socket == null || text == null) {
        promise.reject("ERR_SOCKET", "socket is not open", null)
        return@AsyncFunction
      }
      if (socket.send(text)) {
        promise.resolve(null)
      } else {
        promise.reject("ERR_SOCKET", "socket is closed", null)
      }
    }

    AsyncFunction("closeSocket") { params: Map<String, Any?>, promise: Promise ->
      val id = params["id"] as? String
      if (id != null) {
        val socket = sockets.remove(id)
        socket?.close(1000, null)
      }
      promise.resolve(null)
    }
  }
}
