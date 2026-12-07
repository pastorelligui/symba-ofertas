"""Render a branded 15s offer reel from one authorized product image."""
import sys, json, subprocess, tempfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageOps
Image.MAX_IMAGE_PIXELS = 25000000
W,H=1080,1920
YELLOW="#ffc629"
INK="#191919"
def font(size):
    return ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",size)
def center(d,y,text,size,fill=INK,maxwidth=850):
    while d.textlength(text,font=font(size))>maxwidth and size>18: size-=2
    d.text((W//2,y),text,font=font(size),fill=fill,anchor="mm")
def wrap(d,text,size,width):
    lines=[]; line=""
    for word in text.split():
        candidate=(line+" "+word).strip()
        if d.textlength(candidate,font=font(size))>width and line:
            lines.append(line); line=word
        else: line=candidate
    if line: lines.append(line)
    if len(lines)>3: lines=lines[:3]; lines[-1]+="…"
    return lines
def render(image,meta,output):
    with Image.open(image) as raw:
        product=ImageOps.contain(ImageOps.exif_transpose(raw).convert("RGB"),(820,730))
    with tempfile.TemporaryDirectory() as tmp:
        paths=[]
        for i in range(3):
            im=Image.new("RGB",(W,H),YELLOW if i!=2 else INK)
            d=ImageDraw.Draw(im)
            fg=INK if i!=2 else YELLOW
            center(d,260,"SYMBA OFERTAS",56,fg)
            center(d,355,["ACHADINHO DO DIA","OLHA ESSE PREÇO","GOSTOU DA OFERTA?"][i],52,fg)
            d.rounded_rectangle((85,435,995,1215),radius=48,fill="white")
            im.paste(product,((W-product.width)//2,435+(780-product.height)//2))
            if i==2:
                center(d,1300,"CONFIRA NA VITRINE",55,YELLOW)
                center(d,1390,"symbaofertas.netlify.app",48,"white")
                center(d,1490,"Siga para mais achadinhos",35,"white")
            else:
                for j,line in enumerate(wrap(d,meta["title"],42,850)):
                    center(d,1280+j*58,line,42,fg)
                center(d,1490,meta["price"],80,fg)
            center(d,1600,"Publicidade • Posso receber comissão",27,fg)
            center(d,1655,"Preço e disponibilidade podem mudar",27,fg)
            p=Path(tmp)/f"{i}.png"; im.save(p); paths.append(p)
        # Each scene lasts 5 seconds, with subtle movement; no copyrighted audio.
        parts=[]
        for i,p in enumerate(paths):
            part=Path(tmp)/f"{i}.mp4"
            subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-y","-loop","1","-i",str(p),"-vf","scale=1200:2134,zoompan=z='1+0.00018*on':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=1080x1920:fps=30,fade=t=in:st=0:d=0.2,fade=t=out:st=4.8:d=0.2","-t","5","-c:v","libx264","-threads","2","-preset","fast","-crf","24","-pix_fmt","yuv420p",str(part)],check=True)
            parts.append(part)
        listing=Path(tmp)/"concat.txt"
        listing.write_text("".join(f"file '{p}'\n" for p in parts))
        subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-y","-f","concat","-safe","0","-i",str(listing),"-f","lavfi","-i","anullsrc=channel_layout=stereo:sample_rate=48000","-c:v","copy","-c:a","aac","-b:a","96k","-shortest","-movflags","+faststart",output],check=True)
if __name__=="__main__":
    render(sys.argv[1],json.loads(sys.argv[2]),sys.argv[3])
