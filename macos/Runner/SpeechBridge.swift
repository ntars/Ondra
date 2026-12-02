import AVFoundation
import FlutterMacOS

/// 零成本 TTS 桥：直接用系统的 `AVSpeechSynthesizer`。
///
/// ## 为什么是「零成本」
///
/// 三条路里只有这一条不花钱、不联网、不要 key：
///
/// 1. 云 TTS（各家 API）：最自然，但每句都计费，且离线就哑了；
/// 2. 本地神经 TTS（GPT-SoVITS / Piper 之类）：免费，但要拖一个几百 MB 的模型 + 推理框架，
///    桌宠要 24 小时开着，内存代价不可接受；
/// 3. **系统 TTS**：macOS 自带几十个语音（含中文），零依赖、离线、延迟几十毫秒。
///
/// 这条路和另两条的差别只有一个：**拿不到音频波形**。
/// 没有波形就做不了「按振幅驱动口型」——解法见 `willSpeakRangeOfSpeechString` 下面那段。
///
/// ## 口型怎么办（关键取舍）
///
/// `AVSpeechSynthesizer` 不暴露音频缓冲，但它会在**即将念某个词**时回调
/// `speechSynthesizer(_:willSpeakRangeOfSpeechString:utterance:)`。
/// 这就是一个免费的「音节时钟」：Dart 侧拿它当张口的触发点，
/// 每个词开一次口、按固定时长衰减，口型与语音就能对上七八成。
///
/// 比「按固定频率一直张嘴」强得多（那样像鱼），也比拿真波形差一点
/// （词内部的音节起伏没有）。这个取舍换来的是：**不需要任何音频处理依赖**。
final class SpeechBridge: NSObject, AVSpeechSynthesizerDelegate {
  private let channel: FlutterMethodChannel
  private let synth = AVSpeechSynthesizer()

  init(messenger: FlutterBinaryMessenger) {
    channel = FlutterMethodChannel(name: "ondra/speech", binaryMessenger: messenger)
    super.init()
    synth.delegate = self
    channel.setMethodCallHandler { [weak self] call, reply in
      guard let self else { reply(nil); return }
      switch call.method {
      case "speak":
        reply(self.speak(arguments: call.arguments))
      case "stop":
        reply(self.stop())
      case "voices":
        reply(self.voices())
      case "isSpeaking":
        reply(self.synth.isSpeaking)
      default:
        reply(FlutterMethodNotImplemented)
      }
    }
  }

  /// @param arguments `{text, voice?, rate?, volume?, pitch?}`
  /// @returns 是否真的开始念（空文本 / 已经在念时返回 `false`）
  private func speak(arguments: Any?) -> Bool {
    guard let args = arguments as? [String: Any],
          let text = (args["text"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
          !text.isEmpty
    else { return false }
    // 一段话没念完就再来一段，会变成两个声音叠在一起。先停。
    if synth.isSpeaking {
      synth.stopSpeaking(at: .immediate)
    }
    let utterance = AVSpeechUtterance(string: text)
    utterance.voice = resolveVoice(args["voice"] as? String, text: text)
    // 系统 TTS 的 rate 是 0–1 的抽象值（不是字/秒），默认 0.5 约等于正常语速。
    utterance.rate = clampFloat(args["rate"], fallback: AVSpeechUtteranceDefaultSpeechRate, min: 0.1, max: 1.0)
    utterance.volume = clampFloat(args["volume"], fallback: 1.0, min: 0.0, max: 1.0)
    utterance.pitchMultiplier = clampFloat(args["pitch"], fallback: 1.0, min: 0.5, max: 2.0)
    synth.speak(utterance)
    return true
  }

  private func stop() -> Bool {
    guard synth.isSpeaking else { return false }
    synth.stopSpeaking(at: .immediate)
    return true
  }

  /// 可用语音列表：`[{id, name, language}]`。
  ///
  /// 只列**已安装**的（系统里有一批「可下载」的语音，选了会静默失败）。
  private func voices() -> [[String: Any]] {
    AVSpeechSynthesisVoice.speechVoices()
      .map { voice in
        [
          "id": voice.identifier,
          "name": voice.name,
          "language": voice.language,
        ]
      }
  }

  /// 没指定语音时按文本语言挑。中文文本落到英文语音上会念出字母，
  /// 这是系统 TTS 最容易被判成「坏了」的地方。
  private func resolveVoice(_ identifier: String?, text: String) -> AVSpeechSynthesisVoice? {
    if let identifier, !identifier.isEmpty, let picked = AVSpeechSynthesisVoice(identifier: identifier) {
      return picked
    }
    let language = detectLanguage(text)
    return AVSpeechSynthesisVoice(language: language)
  }

  /// 极简语言判定：有汉字就中文，有假名就日文，否则交给系统默认。
  ///
  /// 不引 NaturalLanguage 框架：这里只需要区分「中文 / 非中文」，
  /// 判错一档的代价只是音色不对，不是功能不可用。
  private func detectLanguage(_ text: String) -> String {
    for scalar in text.unicodeScalars {
      if (0x4E00...0x9FFF).contains(scalar.value) || (0x3400...0x4DBF).contains(scalar.value) {
        return "zh-CN"
      }
      if (0x3040...0x30FF).contains(scalar.value) {
        return "ja-JP"
      }
    }
    return "en-US"
  }

  private func clampFloat(_ raw: Any?, fallback: Float, min: Float, max: Float) -> Float {
    guard let value = raw as? Double else { return fallback }
    return Swift.min(max, Swift.max(min, Float(value)))
  }

  private func emit(_ event: [String: Any]) {
    // 代理回调可能不在主线程（实测在音频线程）。通道必须回主线程发。
    if Thread.isMainThread {
      channel.invokeMethod("onSpeech", arguments: event)
    } else {
      DispatchQueue.main.async { [weak self] in
        self?.channel.invokeMethod("onSpeech", arguments: event)
      }
    }
  }

  // MARK: - AVSpeechSynthesizerDelegate

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
    emit(["event": "start", "text": utterance.speechString])
  }

  /// **口型时钟**：每个词即将被念时回调一次。
  /// `location` / `length` 是这条 utterance 里该词的 UTF-16 区间。
  func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer,
    willSpeakRangeOfSpeechString characterRange: NSRange,
    utterance: AVSpeechUtterance
  ) {
    let ns = utterance.speechString as NSString
    let word = ns.substring(with: characterRange)
    emit([
      "event": "range",
      "text": word,
      "location": characterRange.location,
      "length": characterRange.length,
    ])
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    emit(["event": "finish", "text": utterance.speechString])
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    emit(["event": "cancel", "text": utterance.speechString])
  }
}