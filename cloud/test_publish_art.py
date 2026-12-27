"""Offline Pillow layout tests. No real product, network, or publishing."""
import importlib.util
import io
import pathlib
import unittest
from PIL import Image, ImageChops, ImageDraw

spec=importlib.util.spec_from_file_location("publish_art",pathlib.Path(__file__).with_name("publish-art.py"))
art=importlib.util.module_from_spec(spec)
spec.loader.exec_module(art)


def sample():
    source=Image.new("RGB",(800,600),"#f8f8f8")
    d=ImageDraw.Draw(source)
    d.rounded_rectangle((250,80,550,530),radius=30,fill="#424242")
    out=io.BytesIO()
    source.save(out,"PNG")
    return out.getvalue()


class ArtTest(unittest.TestCase):
    def setUp(self):
        self.raw=sample()
        self.title="Cafeteira Elétrica com Filtro Permanente"
        self.price="A partir de R$ 89,90"
        self.hook="O café passa, mas minhas piadas continuam!"

    def test_default_and_story_keep_exact_bytes(self):
        self.assertEqual(art.render(self.raw,self.title,self.price),art.render(self.raw,self.title,self.price,headline=None))
        self.assertEqual(art.render(self.raw,self.title,self.price,story=True),art.render(self.raw,self.title,self.price,story=True,headline=self.hook))

    def test_creative_jpeg_is_square_and_preserves_price_brand_and_disclosure(self):
        base=art.render(self.raw,self.title,self.price)
        creative=art.render(self.raw,self.title,self.price,headline=self.hook)
        self.assertNotEqual(base,creative)
        with Image.open(io.BytesIO(base)) as before,Image.open(io.BytesIO(creative)) as after:
            self.assertEqual(after.size,(1080,1080))
            self.assertEqual(after.format,"JPEG")
            # The same brand, price, and disclosure are rendered unchanged.
            for region in [(0,0,1080,104),(0,894,1080,975),(0,993,1080,1080)]:
                self.assertIsNone(ImageChops.difference(before.crop(region),after.crop(region)).getbbox())
            self.assertIsNotNone(ImageChops.difference(before.crop((0,685,1080,887)),after.crop((0,685,1080,887))).getbbox())

    def test_long_humor_wraps_without_clipping_or_truncation(self):
        hook="A cafeteira não conta piadas, mas ajuda a aguentar as minhas no domingo!"
        result=art.fit_headline(hook)
        self.assertIsNotNone(result)
        lines,font=result
        self.assertLessEqual(len(lines),2)
        self.assertEqual(" ".join(lines),hook)
        for line in lines:
            self.assertLessEqual(art.text_width(line,font),880)
        with Image.open(io.BytesIO(art.render(self.raw,"W"*140,self.price,headline=hook))) as img:
            self.assertEqual(img.size,(1080,1080))

    def test_invalid_or_unfittable_headline_returns_byte_exact_standard(self):
        base=art.render(self.raw,self.title,self.price)
        for invalid in ["",None,"W"*82,"Uma frase\nOutra frase","x"*83,"texto\u200binvisível"]:
            self.assertEqual(art.render(self.raw,self.title,self.price,headline=invalid),base,repr(invalid))


if __name__=="__main__":
    unittest.main()
