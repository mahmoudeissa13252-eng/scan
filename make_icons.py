from PIL import Image, ImageDraw, ImageFilter


def icon(size, maskable=False):
    S = size * 6
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    # خلفية متدرجة عميقة
    bg = Image.new('RGB', (S, S), (8, 16, 28))
    gd = ImageDraw.Draw(bg)
    for y in range(S):
        t = y / S
        r = int(9 + 9 * t)
        g = int(32 + 62 * t)
        b = int(52 + 74 * t)
        gd.line([(0, y), (S, y)], fill=(r, g, b))
    # وهج دائري أعلى اليسار
    glow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    gl = ImageDraw.Draw(glow)
    gl.ellipse([-S * 0.25, -S * 0.35, S * 0.75, S * 0.55], fill=(0, 205, 180, 60))
    glow = glow.filter(ImageFilter.GaussianBlur(S // 12))
    bg = Image.alpha_composite(bg.convert('RGBA'), glow).convert('RGB')

    mask = Image.new('L', (S, S), 0)
    md = ImageDraw.Draw(mask)
    pad = int(S * 0.1) if maskable else 0
    md.rounded_rectangle([pad, pad, S - 1 - pad, S - 1 - pad], radius=int(S * 0.24), fill=255)
    img.paste(bg, (0, 0), mask)
    d = ImageDraw.Draw(img)

    # ورقة بيضاء
    w, h = int(S * 0.50), int(S * 0.60)
    x0 = (S - w) // 2
    y0 = (S - h) // 2
    fold = int(S * 0.12)
    d.polygon([(x0, y0), (x0 + w - fold, y0), (x0 + w, y0 + fold),
               (x0 + w, y0 + h), (x0, y0 + h)], fill=(255, 255, 255, 242))
    d.polygon([(x0 + w - fold, y0), (x0 + w, y0 + fold), (x0 + w - fold, y0 + fold)],
              fill=(206, 228, 236, 242))

    # سطور: سطر طويل، سطرين أقصر، وخط سفلي مميز بلون التطبيق (اسم «سَطْر»)
    lx = x0 + int(w * 0.17)
    lw = int(w * 0.66)
    th = int(S * 0.030)
    ys = [0.30, 0.44, 0.58]
    widths = [1.0, 0.86, 0.60]
    for y, k in zip(ys, widths):
        yy = y0 + int(h * y)
        d.rounded_rectangle([lx, yy, lx + int(lw * k), yy + th], radius=th // 2, fill=(122, 146, 160, 255))
    # السطر المميز
    yy = y0 + int(h * 0.74)
    d.rounded_rectangle([lx, yy, lx + lw, yy + int(th * 1.35)], radius=th // 2, fill=(0, 205, 180, 255))
    # شعاع مسح رقيق
    by = y0 + int(h * 0.16)
    d.rounded_rectangle([x0 - int(S * 0.035), by, x0 + w + int(S * 0.035), by + int(S * 0.022)],
                        radius=int(S * 0.011), fill=(0, 205, 180, 150))
    return img.resize((size, size), Image.LANCZOS)


icon(192).save('icons/icon-192.png')
icon(512).save('icons/icon-512.png')
icon(512, maskable=True).save('icons/icon-maskable-512.png')
icon(180).save('icons/apple-touch-icon.png')
icon(32).save('icons/favicon-32.png')
print('icons ok')
