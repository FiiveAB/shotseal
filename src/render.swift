import AppKit
import ImageIO
import UniformTypeIdentifiers

struct Job: Decodable {
  let source, output, layout, family, background, text, accent, font: String
  let width, height: Int
  let caption, brand, frame: String?
}

struct Failure: Error, CustomStringConvertible {
  let description: String
  init(_ description: String) { self.description = description }
}

func rgb(_ value: String) throws -> NSColor {
  guard value.count == 6, let x = Int(value, radix: 16) else {
    throw Failure("\"\(value)\" is not a six digit hex colour")
  }
  return NSColor(
    srgbRed: CGFloat(x >> 16) / 255, green: CGFloat(x >> 8 & 255) / 255,
    blue: CGFloat(x & 255) / 255, alpha: 1)
}

func typeface(_ design: String, _ size: CGFloat, _ weight: NSFont.Weight) -> NSFont {
  let base = NSFont.systemFont(ofSize: size, weight: weight)
  let wanted: NSFontDescriptor.SystemDesign? =
    design == "rounded" ? .rounded : design == "serif" ? .serif : nil
  guard let wanted, let descriptor = base.fontDescriptor.withDesign(wanted) else { return base }
  return NSFont(descriptor: descriptor, size: size) ?? base
}

func draw(_ job: Job) throws {
  let w = CGFloat(job.width)
  let h = CGFloat(job.height)
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: job.source) as CFURL, nil),
    CGImageSourceGetCount(src) == 1, CGImageSourceGetType(src) == UTType.png.identifier as CFString,
    let shot = CGImageSourceCreateImageAtIndex(src, 0, nil),
    CGImageSourceGetStatus(src) == .statusComplete
  else { throw Failure("the screenshot is not a complete PNG image") }
  // No alpha channel: App Store Connect rejects images that have one.
  guard let space = CGColorSpace(name: CGColorSpace.sRGB),
    let ctx = CGContext(
      data: nil, width: job.width, height: job.height, bitsPerComponent: 8, bytesPerRow: 0,
      space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { throw Failure("could not create a \(job.width)x\(job.height) canvas") }
  NSGraphicsContext.saveGraphicsState()
  defer { NSGraphicsContext.restoreGraphicsState() }
  NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: false)
  let bounds = CGRect(x: 0, y: 0, width: w, height: h)
  try rgb(job.background).setFill()
  bounds.fill()
  ctx.interpolationQuality = .high

  if job.layout == "none" {
    guard shot.width == job.width, shot.height == job.height else {
      throw Failure("the screenshot is \(shot.width)x\(shot.height), expected \(job.width)x\(job.height)")
    }
    ctx.draw(shot, in: bounds)
  } else {
    let top = job.layout == "caption-top"
    // The caption gets a quarter of the canvas, the screenshot the rest.
    let band = (h * 0.25).rounded()
    let edge = (h * 0.035).rounded()
    let scale = min(w * 0.80 / CGFloat(shot.width), (h - band - edge) / CGFloat(shot.height))
    guard scale <= 1.001 else { throw Failure("the screenshot is smaller than the canvas allows") }
    let sw = (CGFloat(shot.width) * scale).rounded()
    let sh = (CGFloat(shot.height) * scale).rounded()
    let screen = CGRect(
      x: ((w - sw) / 2).rounded(), y: top ? edge : h - edge - sh, width: sw, height: sh)
    let corner = sw * (job.family == "ipad" ? 0.035 : 0.115)

    let captionArea =
      top
      ? CGRect(x: 0, y: screen.maxY, width: w, height: h - screen.maxY)
      : CGRect(x: 0, y: 0, width: w, height: screen.minY)
    let unit = (w * h).squareRoot()
    var blocks: [(NSAttributedString, CGFloat)] = []
    if let brand = job.brand, !brand.isEmpty {
      let size = unit * 0.019
      blocks.append(
        (
          NSAttributedString(
            string: brand.uppercased(),
            attributes: [
              .font: typeface(job.font, size, .bold), .foregroundColor: try rgb(job.accent),
              .kern: size * 0.14,
            ]), size * 1.1
        ))
    }
    if let caption = job.caption, !caption.isEmpty {
      let lines = caption.components(separatedBy: "\n")
      let ink = try rgb(job.text)
      let limit = w * 0.88
      var size = unit * 0.062
      func line(_ string: String, _ size: CGFloat) -> NSAttributedString {
        NSAttributedString(
          string: string,
          attributes: [
            .font: typeface(job.font, size, .heavy), .foregroundColor: ink, .kern: -size * 0.015,
          ])
      }
      let widest = lines.map { line($0, size).size().width }.max() ?? 0
      if widest > limit { size = (size * limit / widest).rounded(.down) }
      guard size >= unit * 0.034 else {
        throw Failure("the caption \"\(caption.replacingOccurrences(of: "\n", with: " / "))\" does not fit. Shorten it.")
      }
      for (i, string) in lines.enumerated() {
        blocks.append((line(string, size), i == lines.count - 1 ? 0 : size * 0.08))
      }
    }
    let total = blocks.reduce(CGFloat(0)) { $0 + $1.0.size().height + $1.1 }
    guard total <= captionArea.height * 0.86 else {
      throw Failure("the caption is too tall for the space above the screenshot")
    }
    var y = (captionArea.midY + total / 2).rounded()
    for (label, gap) in blocks {
      let size = label.size()
      guard size.width <= w * 0.92 else { throw Failure("the app name does not fit on one line") }
      y -= size.height
      label.draw(at: CGPoint(x: ((w - size.width) / 2).rounded(), y: y))
      y -= gap
    }

    // A plain outline, not Apple's device artwork, which may only be used unmodified.
    let rim = job.frame == nil ? 0 : (sw * 0.017).rounded()
    let outer = screen.insetBy(dx: -rim, dy: -rim)
    ctx.saveGState()
    ctx.setShadow(
      offset: CGSize(width: 0, height: -h * 0.008), blur: h * 0.02,
      color: NSColor.black.withAlphaComponent(0.28).cgColor)
    try rgb(job.frame ?? job.background).setFill()
    NSBezierPath(roundedRect: outer, xRadius: corner + rim, yRadius: corner + rim).fill()
    ctx.restoreGState()
    ctx.saveGState()
    NSBezierPath(roundedRect: screen, xRadius: corner, yRadius: corner).addClip()
    ctx.draw(shot, in: screen)
    ctx.restoreGState()
  }

  guard let image = ctx.makeImage(),
    let dest = CGImageDestinationCreateWithURL(
      URL(fileURLWithPath: job.output) as CFURL, UTType.png.identifier as CFString, 1, nil)
  else { throw Failure("could not write \(job.output)") }
  CGImageDestinationAddImage(dest, image, nil)
  guard CGImageDestinationFinalize(dest) else { throw Failure("could not write \(job.output)") }
}

do {
  let jobs = try JSONDecoder().decode(
    [Job].self, from: FileHandle.standardInput.readDataToEndOfFile())
  for job in jobs {
    do { try autoreleasepool { try draw(job) } } catch {
      fputs("\(job.output): \(error)\n", stderr)
      exit(1)
    }
  }
} catch {
  fputs("Invalid render plan: \(error)\n", stderr)
  exit(1)
}
