import io, sys, json, textwrap
from PIL import Image, ImageDraw, ImageFont, ImageOps
Image.MAX_IMAGE_PIXELS = 25000000

def render(raw, title, price):
    with Image.open(io.BytesIO(raw)) as im:
        im = ImageOps.contain(ImageOps.exif_transpose(im).convert("RGB"), (650, 630))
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

if __name__=="__main__":
    meta=json.loads(sys.argv[1]);sys.stdout.buffer.write(render(sys.stdin.buffer.read(),meta["title"],meta["price"]))
