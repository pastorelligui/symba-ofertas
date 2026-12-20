import sys
from io import BytesIO

from PIL import Image, ImageOps


def make_thumbnail(raw):
    with Image.open(BytesIO(raw)) as source:
        if source.width * source.height > 16_000_000:
            raise ValueError("Imagem acima de 16 megapixels")
        photo = ImageOps.exif_transpose(source)
        photo.thumbnail((240, 240), Image.Resampling.LANCZOS)
        photo = photo.convert("RGBA")
        background = Image.new("RGB", photo.size, "white")
        background.paste(photo, mask=photo.getchannel("A"))
        output = BytesIO()
        background.save(output, "JPEG", quality=76, optimize=True)
        return output.getvalue()


if __name__ == "__main__":
    sys.stdout.buffer.write(make_thumbnail(sys.stdin.buffer.read()))
