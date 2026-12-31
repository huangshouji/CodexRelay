import AppKit
import CoreImage

// The QR contains only the HTTPS address. The one-use code arrives on stdin.
guard let address = readLine(), let url = URL(string: address),
      url.scheme == "https", let code = readLine(), code.isEmpty || code.count == 8,
      code.allSatisfy({ $0.isNumber }) else { exit(1) }

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let alert = NSAlert()
alert.messageText = code.isEmpty ? "在 iPhone 上继续此会话" : "在 iPhone 上连接 Relay"
alert.informativeText = code.isEmpty
    ? "打开 Tailscale，用相机扫码进入已配对的 Safari。也可以在主屏幕上的 Relay 中选择此会话。"
    : "打开 Tailscale，用相机扫码进入 Safari。若要添加到主屏幕，请先添加，再从主屏幕打开并配对。"
alert.addButton(withTitle: "完成")
let pane = NSView(frame: NSRect(x: 0, y: 0, width: 320, height: 300))
func label(_ value: String, _ y: CGFloat, _ font: NSFont, _ color: NSColor = .labelColor) {
    let field = NSTextField(labelWithString: value)
    field.frame = NSRect(x: 0, y: y, width: 320, height: ceil(font.pointSize * 1.55))
    field.alignment = .center
    field.font = font
    field.textColor = color
    pane.addSubview(field)
}

let filter = CIFilter(name: "CIQRCodeGenerator")!
filter.setValue(Data(address.utf8), forKey: "inputMessage")
filter.setValue("M", forKey: "inputCorrectionLevel")
let qr = filter.outputImage!
let white = CIImage(color: .white).cropped(to: qr.extent.insetBy(dx: -4, dy: -4))
let scaled = qr.composited(over: white).transformed(by: CGAffineTransform(scaleX: 10, y: 10))
let bitmap = CIContext().createCGImage(scaled, from: scaled.extent)!
let image = NSImage(cgImage: bitmap, size: NSSize(width: 180, height: 180))
if CommandLine.arguments.count == 2 {
    let png = NSBitmapImageRep(cgImage: bitmap).representation(using: .png, properties: [:])!
    try png.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
    exit(0)
}
let view = NSImageView(frame: NSRect(x: 70, y: 112, width: 180, height: 180))
view.image = image
pane.addSubview(view)
label(address.components(separatedBy: "#")[0], 84, .systemFont(ofSize: 13), .secondaryLabelColor)
if code.isEmpty {
    label("当前会话", 39, .systemFont(ofSize: 18, weight: .semibold))
    label("二维码不含登录凭证。", 8, .systemFont(ofSize: 13), .secondaryLabelColor)
} else {
    label(String(code.prefix(4)) + " " + String(code.suffix(4)), 31, .monospacedDigitSystemFont(ofSize: 30, weight: .semibold))
    label("配对码 5 分钟内有效，仅限一次，请勿分享。", 4, .systemFont(ofSize: 13), .secondaryLabelColor)
}
alert.accessoryView = pane
alert.window.sharingType = .none
app.activate(ignoringOtherApps: true)
_ = Timer.scheduledTimer(withTimeInterval: 300, repeats: false) { _ in NSApp.abortModal() }
alert.runModal()
