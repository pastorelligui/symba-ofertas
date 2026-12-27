import io, sys, json, textwrap, os, unicodedata
from PIL import Image, ImageDraw, ImageFont, ImageOps
Image.MAX_IMAGE_PIXELS = 25000000

def render(raw, title, price, story=False, headline=None):
    with Image.open(io.BytesIO(raw)) as im:
        im = ImageOps.contain(ImageOps.exif_transpose(im).convert("RGB"), (650, 630))
    if story:
        return render_story(im, title, price)
    if headline:
        creative = render_creative_feed(im, title, price, headline)
        if creative is not None:
            return creative
    canvas = Image.new("RGB", (1080,1080), "#ffc629")
    d = ImageDraw.Draw(canvas)
    def font(s,bold=True):
        return ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans"+("-Bold" if bold else "")+".ttf",s)
    d.text((540,58),"SYMBA OFERTAS",font=font(56),fill="#191919",anchor="mm")
    d.rounded_rectangle((90,110,990,755),radius=32,fill="white")
    canvas.paste(im,((1080-im.width)//2,110+(645-im.height)//2))
    lines=textwrap.wrap(title,42,break_long_words=True)[:2]
    if len(" ".join(lines))<len(title): lines[-1]=lines[-1][:39]+"…"
    for i,line in enumerate(lines): d.text((540,791+i*44),line,font=font(34),fill="#191919",anchor="mm")
    d.text((540,925),price,font=font(61),fill="#191919",anchor="mm")
    d.text((540,1020),"Publicidade • Preço sujeito a alteração",font=font(25,False),fill="#191919",anchor="mm")
    out=io.BytesIO();canvas.save(out,format="JPEG",quality=88);return out.getvalue()


def feed_font(size, bold=True):
    return ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans"+("-Bold" if bold else "")+".ttf", size)


def text_width(value, font):
    left, _, right, _ = font.getbbox(value)
    return max(right-left, font.getlength(value))


def wrap_pixels(value, font, width, max_lines=2):
    """Wrap at word boundaries, returning None rather than truncating a joke."""
    lines, current = [], ""
    for word in value.split():
        if text_width(word, font) > width:
            return None
        candidate = (current+" "+word).strip()
        if text_width(candidate, font) <= width:
            current = candidate
        else:
            lines.append(current)
            current = word
    if current:
        lines.append(current)
    return lines if 0 < len(lines) <= max_lines else None


def fit_headline(value, width=880):
    if (not isinstance(value, str) or not value.strip() or len(value)>82
        or any(unicodedata.category(c)[0]=="C" or c in "\u2028\u2029" for c in value)):
        return None
    for size in range(42, 27, -2):
        font = feed_font(size)
        lines = wrap_pixels(value, font, width)
        if lines:
            return lines, font
    return None


def fit_fixed_lines(lines, start, minimum, width=880):
    for size in range(start, minimum-1, -2):
        font=feed_font(size)
        if all(text_width(line,font)<=width for line in lines):
            return font
    return None


def render_creative_feed(im, title, price, headline):
    fitted=fit_headline(headline)
    if not fitted:
        return None
    lines, hook_font=fitted
    # Keep the same visible product name (including its legacy truncation),
    # exact price and disclosure. Only the hierarchy and photo panel change.
    title_lines=textwrap.wrap(title,42,break_long_words=True)[:2]
    if not title_lines:
        return None
    if len(" ".join(title_lines))<len(title):
        title_lines[-1]=title_lines[-1][:39]+"…"
    title_font=fit_fixed_lines(title_lines,28,18)
    price_font=fit_fixed_lines([price],61,33,width=900)
    if title_font is None or price_font is None:
        return None
    canvas=Image.new("RGB",(1080,1080),"#ffc629")
    d=ImageDraw.Draw(canvas)
    d.text((540,58),"SYMBA OFERTAS",font=feed_font(56),fill="#191919",anchor="mm")
    d.rounded_rectangle((90,110,990,685),radius=32,fill="white")
    im=ImageOps.contain(im,(650,555))
    canvas.paste(im,((1080-im.width)//2,110+(575-im.height)//2))
    # The headline never overlaps the product name or price.
    for i,line in enumerate(lines):
        d.text((540,744 if len(lines)==1 else 723+i*43),line,font=hook_font,fill="#191919",anchor="mm")
    for i,line in enumerate(title_lines):
        d.text((540,835 if len(title_lines)==1 else 820+i*31),line,font=title_font,fill="#191919",anchor="mm")
    d.text((540,925),price,font=price_font,fill="#191919",anchor="mm")
    d.text((540,1020),"Publicidade • Preço sujeito a alteração",font=feed_font(25,False),fill="#191919",anchor="mm")
    out=io.BytesIO();canvas.save(out,format="JPEG",quality=88);return out.getvalue()


def render_story(im, title, price):
    canvas = Image.new("RGB", (1080,1920), "#ffc629")
    d = ImageDraw.Draw(canvas)
    def font(s,bold=True):
        return ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans"+("-Bold" if bold else "")+".ttf",s)
    def center(y, value, size, fill="#191919"):
        while d.textlength(value,font=font(size))>920 and size>18:
            size-=2
        d.text((540,y),value,font=font(size),fill=fill,anchor="mm")
    center(260,"SYMBA OFERTAS",64)
    center(345,"ACHADINHO DO DIA",42)
    d.rounded_rectangle((70,410,1010,1130),radius=42,fill="white")
    im=ImageOps.contain(im,(850,680))
    canvas.paste(im,((1080-im.width)//2,410+(720-im.height)//2))
    lines=textwrap.wrap(title,36,break_long_words=True)[:3]
    if len(" ".join(lines))<len(title): lines[-1]=lines[-1][:33]+"…"
    for i,line in enumerate(lines): center(1190+i*54,line,45)
    center(1415,price,76)
    d.rounded_rectangle((75,1490,1005,1635),radius=35,fill="#191919")
    if os.environ.get("SYMBA_STORY_DM_CTA") == "true":
        center(1532,"RESPONDA QUERO",44,"white")
        center(1590,"Receba o link por mensagem",34,"white")
    else:
        center(1532,"CONFIRA NA VITRINE",38,"white")
        center(1590,"symbaofertas.netlify.app",41,"white")
    center(1690,"Publicidade • Preço sujeito a alteração",29)
    out=io.BytesIO();canvas.save(out,format="JPEG",quality=88);return out.getvalue()

if __name__=="__main__":
    meta=json.loads(sys.argv[1]);sys.stdout.buffer.write(render(sys.stdin.buffer.read(),meta["title"],meta["price"],meta.get("story",False),meta.get("headline")))
