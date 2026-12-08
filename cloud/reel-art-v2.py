"""Symba V2: motion poster with original, locally synthesized audio."""
import hashlib, json, math, shutil, subprocess, sys, tempfile, wave
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageOps

Image.MAX_IMAGE_PIXELS = 25000000
W,H,FPS=720,1280,30
SCENE=4.5
YELLOW="#ffc629"
INK="#171717"
CREAM="#fff7df"
FONT="/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

def font(size): return ImageFont.truetype(FONT,size)
def center(d,y,text,size,color,width=580):
    while size>16 and d.textlength(text,font=font(size))>width: size-=1
    d.text((W//2,y),text,font=font(size),fill=color,anchor="mm")

def wrap(d,text,size,width):
    lines=[]; line=""
    for word in text.split():
        candidate=(line+" "+word).strip()
        if line and d.textlength(candidate,font=font(size))>width:
            lines.append(line); line=word
        else: line=candidate
    if line: lines.append(line)
    if len(lines)>3: lines=lines[:3]; lines[-1]+="…"
    return lines

def scene_frame(product,meta,i,t,variant):
    dark=(i in (0,3)) if variant==0 else (i in (1,3))
    bg=INK if dark else YELLOW
    fg=CREAM if dark else INK
    accent=YELLOW if dark else INK
    im=Image.new("RGB",(W,H),bg); d=ImageDraw.Draw(im)
    # Quiet geometry, editorial safe area, persistent brand.
    d.ellipse((-195,270,280,735),outline=accent,width=2)
    d.ellipse((490,560,920,990),outline=accent,width=2)
    d.rounded_rectangle((75,139,645,181),radius=21,fill=accent)
    center(d,160,"SYMBA OFERTAS  /  ACHADINHOS",17,INK if dark else YELLOW)
    for k in range(4):
        d.rounded_rectangle((80+k*143,198,212+k*143,204),radius=3,fill=accent if k<=i else ("#555555" if dark else "#e4ab23"))
    titles=("OLHA ESSE ACHADO!", "DE PERTO", "PREÇO DA OFERTA", "QUER CONFERIR?") if variant==0 else ("GARIMPO DO DIA", "ACHADINHO SYMBA", "OLHA O PREÇO", "CONFIRA NA VITRINE")
    center(d,256,titles[i],44,fg)
    # A fixed photo card with independent product motion, not a zoom on text.
    d.rounded_rectangle((69,318,651,811),radius=32,fill="#000000" if dark else "#d49f22")
    d.rounded_rectangle((78,306,642,797),radius=30,fill="white")
    ease=1-(1-min(t/.5,1))**3
    zoom=(.88+.12*ease)*(1+.025*math.sin(t*1.3))
    p=ImageOps.contain(product,(int(510*zoom),int(439*zoom)))
    dy=int((1-ease)*18+4*math.sin(t*1.9))
    im.paste(p,((W-p.width)//2,551-p.height//2+dy))
    d=ImageDraw.Draw(im)
    if i in (0,1):
        for j,line in enumerate(wrap(d,meta["title"],31,565)):
            center(d,848+j*43,line,31,fg)
        center(d,1010,meta["price"],49,accent)
    elif i==2:
        center(d,868,"A PARTIR DE" if meta["price"].lower().startswith("a partir de ") else "POR",26,fg)
        center(d,950,meta["price"].removeprefix("A partir de "),76,accent)
        center(d,1020,"Veja condições na vitrine",24,fg)
    else:
        center(d,862,"LINK NA VITRINE",43,accent)
        center(d,927,"symbaofertas.netlify.app",33,fg)
        center(d,986,"Busque pelo nome do produto",23,fg)
        center(d,1030,"Siga para novos achadinhos",24,fg)
    center(d,1090,"Publicidade • Posso receber comissão",18,fg)
    center(d,1118,"Preço e disponibilidade podem mudar",18,fg)
    return im

def spoken_price(price):
    import re
    m=re.search(r"R\$\s*([\d.]+),(\d{2})",price)
    if not m: return "Confira o preço na tela."
    reais=int(m.group(1).replace(".","")); cents=int(m.group(2))
    value=f"{reais} "+("real" if reais==1 else "reais")
    if cents: value+=f" e {cents} "+("centavo" if cents==1 else "centavos")
    return ("A partir de " if "partir" in price.lower() else "Por ")+value+"."

def audio(meta,tmp,voice=True):
    target=Path(tmp)/"audio.wav"
    phrases=["Olha esse achado da Simba!","Confira os detalhes do produto.",spoken_price(meta["price"]),"Veja na vitrine. Publicidade de afiliado."]
    rate=24000; total=int(rate*SCENE*4); samples=[0.0]*total
    for i,phrase in enumerate(phrases):
        start=int((i*SCENE+.18)*rate)
        if voice:
            if not shutil.which("espeak-ng"): raise RuntimeError("espeak-ng ausente")
            raw=Path(tmp)/f"voice{i}.wav"; converted=Path(tmp)/f"voice{i}-24.wav"
            subprocess.run(["espeak-ng","-v","pt-br","-s","175","-w",str(raw),phrase],check=True)
            subprocess.run(["ffmpeg","-v","error","-y","-i",str(raw),"-ar",str(rate),"-ac","1","-c:a","pcm_s16le",str(converted)],check=True)
            import array
            with wave.open(str(converted),"rb") as f:
                data=array.array("h",f.readframes(f.getnframes()))
            if sys.byteorder!="little": data.byteswap()
            duration=(len(data)/rate)
            if duration>SCENE-.35:
                # Fit full speech to its scene without truncating.
                fast=Path(tmp)/f"voice{i}-fit.wav"
                factor=duration/(SCENE-.4)
                subprocess.run(["ffmpeg","-v","error","-y","-i",str(converted),"-af",f"atempo={factor:.5f}","-ar",str(rate),"-ac","1",str(fast)],check=True)
                with wave.open(str(fast),"rb") as f: data=array.array("h",f.readframes(f.getnframes()))
                if sys.byteorder!="little": data.byteswap()
            for j,v in enumerate(data[:int((SCENE-.2)*rate)]):
                if start+j<total: samples[start+j]+=v*.65
        # Short original transition chime, independent of voice.
        for j in range(int(.12*rate)):
            k=int(i*SCENE*rate)+j
            samples[k]+=1900*math.sin(2*math.pi*(550+i*100)*j/rate)*(1-j/(.12*rate))**2
    import array
    pcm=array.array("h",(max(-32768,min(32767,int(v))) for v in samples))
    if sys.byteorder!="little": pcm.byteswap()
    with wave.open(str(target),"wb") as f:
        f.setnchannels(1);f.setsampwidth(2);f.setframerate(rate);f.writeframes(pcm.tobytes())
    return target

def render(image,meta,output,voice=True):
    with Image.open(image) as raw:
        product=ImageOps.contain(ImageOps.exif_transpose(raw).convert("RGB"),(540,465))
    variant=hashlib.sha256(meta["title"].encode()).digest()[0]%2
    with tempfile.TemporaryDirectory() as tmp:
        track=audio(meta,tmp,voice)
        args=["ffmpeg","-hide_banner","-loglevel","error","-y","-f","rawvideo","-pix_fmt","rgb24","-s",f"{W}x{H}","-r",str(FPS),"-i","pipe:0","-i",str(track),"-vf","scale=1080:1920:flags=lanczos","-c:v","libx264","-threads","2","-preset","fast","-crf","23","-pix_fmt","yuv420p","-c:a","aac","-b:a","96k","-ar","48000","-ac","2","-movflags","+faststart","-shortest",str(output)]
        p=subprocess.Popen(args,stdin=subprocess.PIPE)
        try:
            for i in range(4):
                for frame in range(round(SCENE*FPS)):
                    p.stdin.write(scene_frame(product,meta,i,frame/FPS,variant).tobytes())
            p.stdin.close()
            if p.wait()!=0: raise RuntimeError("ffmpeg falhou")
        finally:
            if p.poll() is None: p.kill();p.wait()

if __name__=="__main__":
    render(sys.argv[1],json.loads(sys.argv[2]),sys.argv[3])
