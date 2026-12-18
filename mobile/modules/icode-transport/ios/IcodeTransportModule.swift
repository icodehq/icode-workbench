import CryptoKit
import ExpoModulesCore
import Foundation

private func pinnedFingerprintMatches(trust: SecTrust, expectedFingerprint: String) -> Bool {
  guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
    let leaf = chain.first
  else {
    return false
  }
  let data = SecCertificateCopyData(leaf) as Data
  let digest = SHA256.hash(data: data)
  let actual = "sha256:" + digest.map { String(format: "%02x", $0) }.joined()
  return actual == expectedFingerprint.lowercased()
}

final class PinnedSessionDelegate: NSObject, URLSessionDelegate {
  private let expectedFingerprint: String

  init(fingerprint: String) {
    self.expectedFingerprint = fingerprint.lowercased()
  }

  func urlSession(
    _ session: URLSession,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let trust = challenge.protectionSpace.serverTrust,
      pinnedFingerprintMatches(trust: trust, expectedFingerprint: expectedFingerprint)
    else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    completionHandler(.useCredential, URLCredential(trust: trust))
  }
}

final class PinnedWebSocketDelegate: NSObject, URLSessionWebSocketDelegate {
  private let expectedFingerprint: String
  private let onOpen: () -> Void
  private let onClose: (Int, String?) -> Void

  init(
    fingerprint: String,
    onOpen: @escaping () -> Void,
    onClose: @escaping (Int, String?) -> Void
  ) {
    self.expectedFingerprint = fingerprint.lowercased()
    self.onOpen = onOpen
    self.onClose = onClose
  }

  func urlSession(
    _ session: URLSession,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let trust = challenge.protectionSpace.serverTrust,
      pinnedFingerprintMatches(trust: trust, expectedFingerprint: expectedFingerprint)
    else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    completionHandler(.useCredential, URLCredential(trust: trust))
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol protocol: String?
  ) {
    onOpen()
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
    reason: Data?
  ) {
    let text = reason.flatMap { String(data: $0, encoding: .utf8) }
    onClose(closeCode.rawValue, text)
  }
}

private final class PinnedSocketHandle {
  let session: URLSession
  let task: URLSessionWebSocketTask
  let delegate: PinnedWebSocketDelegate

  init(session: URLSession, task: URLSessionWebSocketTask, delegate: PinnedWebSocketDelegate) {
    self.session = session
    self.task = task
    self.delegate = delegate
  }
}

public class IcodeTransportModule: Module {
  private let lock = NSLock()
  private var sockets: [String: PinnedSocketHandle] = [:]

  private func emit(_ payload: [String: Any]) {
    DispatchQueue.main.async { [weak self] in
      self?.sendEvent("onSocketEvent", payload)
    }
  }

  private func socketHandle(id: String) -> PinnedSocketHandle? {
    lock.lock()
    defer { lock.unlock() }
    return sockets[id]
  }

  private func removeSocket(id: String, task: URLSessionWebSocketTask) {
    lock.lock()
    let removed = sockets[id]
    if removed?.task === task {
      sockets.removeValue(forKey: id)
    }
    lock.unlock()
    if let removed, removed.task === task {
      removed.session.invalidateAndCancel()
    }
  }

  private func closeSocket(id: String) {
    lock.lock()
    let removed = sockets.removeValue(forKey: id)
    lock.unlock()
    guard let removed else { return }
    removed.task.cancel(with: .normalClosure, reason: nil)
    removed.session.invalidateAndCancel()
  }

  private func receive(id: String, task: URLSessionWebSocketTask) {
    task.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(let message):
        switch message {
        case .string(let text):
          self.emit(["id": id, "type": "message", "data": text])
        case .data(let data):
          if let text = String(data: data, encoding: .utf8) {
            self.emit(["id": id, "type": "message", "data": text])
          }
        @unknown default:
          break
        }
        self.receive(id: id, task: task)
      case .failure(let error):
        self.emit(["id": id, "type": "error", "message": error.localizedDescription])
        self.emit(["id": id, "type": "close"])
        self.removeSocket(id: id, task: task)
      }
    }
  }

  public func definition() -> ModuleDefinition {
    Name("IcodeTransport")
    Events("onSocketEvent")

    AsyncFunction("request") { (params: [String: Any], promise: Promise) in
      guard let rawURL = params["url"] as? String,
        let url = URL(string: rawURL),
        let fingerprint = params["fingerprint"] as? String,
        !fingerprint.isEmpty
      else {
        promise.reject("ERR_INVALID_REQUEST", "url and fingerprint are required")
        return
      }
      let method = (params["method"] as? String) ?? "GET"
      let timeoutMs = (params["timeoutMs"] as? NSNumber)?.doubleValue ?? 15000
      let headers = (params["headers"] as? [String: Any]) ?? [:]
      var request = URLRequest(url: url)
      request.httpMethod = method
      request.timeoutInterval = max(1, timeoutMs / 1000)
      for (name, value) in headers {
        if let text = value as? String {
          request.setValue(text, forHTTPHeaderField: name)
        }
      }
      if let bodyBase64 = params["bodyBase64"] as? String, let data = Data(base64Encoded: bodyBase64) {
        request.httpBody = data
      } else if let body = params["body"] as? String {
        request.httpBody = body.data(using: .utf8)
      }

      let delegate = PinnedSessionDelegate(fingerprint: fingerprint)
      let configuration = URLSessionConfiguration.ephemeral
      configuration.timeoutIntervalForRequest = max(1, timeoutMs / 1000)
      configuration.timeoutIntervalForResource = max(1, timeoutMs / 1000)
      let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
      session.dataTask(with: request) { data, response, error in
        defer { session.finishTasksAndInvalidate() }
        if let error {
          promise.reject("ERR_NETWORK", error.localizedDescription)
          return
        }
        guard let http = response as? HTTPURLResponse else {
          promise.reject("ERR_NETWORK", "response is not HTTP")
          return
        }
        var responseHeaders: [String: String] = [:]
        for (name, value) in http.allHeaderFields {
          responseHeaders[String(describing: name)] = String(describing: value)
        }
        var payload: [String: Any] = [
          "status": http.statusCode,
          "headers": responseHeaders,
          "body": data.flatMap { String(data: $0, encoding: .utf8) } ?? "",
        ]
        if (params["responseEncoding"] as? String) == "base64" {
          payload["bodyBase64"] = data?.base64EncodedString() ?? ""
        }
        promise.resolve(payload)
      }.resume()
    }

    AsyncFunction("openSocket") { (params: [String: Any], promise: Promise) in
      guard let id = params["id"] as? String, !id.isEmpty,
        let rawURL = params["url"] as? String,
        let url = URL(string: rawURL),
        let fingerprint = params["fingerprint"] as? String,
        !fingerprint.isEmpty
      else {
        promise.reject("ERR_INVALID_REQUEST", "id, url and fingerprint are required")
        return
      }
      let headers = (params["headers"] as? [String: Any]) ?? [:]
      let delegate = PinnedWebSocketDelegate(
        fingerprint: fingerprint,
        onOpen: { [weak self] in
          self?.emit(["id": id, "type": "open"])
        },
        onClose: { [weak self] code, reason in
          self?.emit(["id": id, "type": "close", "code": code, "reason": reason ?? ""])
        }
      )
      let configuration = URLSessionConfiguration.ephemeral
      configuration.timeoutIntervalForRequest = 30
      let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
      var request = URLRequest(url: url)
      for (name, value) in headers {
        if let text = value as? String {
          request.setValue(text, forHTTPHeaderField: name)
        }
      }
      let task = session.webSocketTask(with: request)
      let handle = PinnedSocketHandle(session: session, task: task, delegate: delegate)
      self.lock.lock()
      let existing = self.sockets[id]
      self.sockets[id] = handle
      self.lock.unlock()
      if let existing {
        existing.task.cancel(with: .normalClosure, reason: nil)
        existing.session.invalidateAndCancel()
      }
      task.resume()
      self.receive(id: id, task: task)
      promise.resolve(id)
    }

    AsyncFunction("sendSocket") { (params: [String: Any], promise: Promise) in
      guard let id = params["id"] as? String,
        let text = params["text"] as? String,
        let handle = self.socketHandle(id: id)
      else {
        promise.reject("ERR_SOCKET", "socket is not open")
        return
      }
      handle.task.send(.string(text)) { error in
        if let error {
          promise.reject("ERR_SOCKET", error.localizedDescription)
        } else {
          promise.resolve()
        }
      }
    }

    AsyncFunction("closeSocket") { (params: [String: Any], promise: Promise) in
      if let id = params["id"] as? String {
        self.closeSocket(id: id)
      }
      promise.resolve()
    }
  }
}
