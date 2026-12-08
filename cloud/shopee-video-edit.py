#!/usr/bin/env python3
"""Finish original Shopee product footage without inventing demonstrations."""
import argparse, importlib.util, json, subprocess, tempfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

W,H=1080,1920
FONT="/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
INK="#211d18"
YELLOW="#ffca28"

def run(args): return subprocess.run(args, check=True, capture_output=True, text=True)
def duration(path):
    data=json.loads(run(["ffprobe","-v","error","-show_streams","-show_format","-of","json",str(path)]).stdout)
    if not any(s.get("codec_type")=="video" and not s.get("disposition",{}).get("attached_pic") for s in data["streams"]):
        raise ValueError("Forneça um vídeo real, não uma imagem.")
    return float(data["format"]["duration"])

def overlay(path,title):
    im=Image.new("RGBA",(W,H)); d=ImageDraw.Draw(im)
    d.rounded_rectangle((65,115,515,190),radius=25,fill=YELLOW)
    d.text((90,152),"SYMBA OFERTAS",font=ImageFont.truetype(FONT,35),fill=INK,anchor="lm")
    # Keep the actual demonstration visible; no claims or prices inferred.
    d.rounded_rectangle((60,1360,880,1570),radius=28,fill=(33,29,24,235))
    f=ImageFont.truetype(FONT,35); words=title.split(); lines=[]; line=""
    for word in words:
        candidate=(line+" "+word).strip()
        if line and d.textlength(candidate,font=f)>740: lines.append(line);line=word
        else: line=candidate
    if line:lines.append(line)
    if len(lines)>2:lines=lines[:2];lines[-1]=lines[-1][:36]+"…"
    for i,line in enumerate(lines):
        while d.textlength(line,font=f)>740:line=line[:-2]+"…"
        d.text((95,1395+i*45),line,font=f,fill="white")
    d.text((95,1510),"Publicidade • Posso receber comissão",font=ImageFont.truetype(FONT,27),fill=YELLOW)
    im.save(path)
def cta(path):
    im=Image.new("RGBA",(W,H));d=ImageDraw.Draw(im)
    d.rounded_rectangle((60,1180,880,1330),radius=28,fill=YELLOW)
    for i,line in enumerate(("Confira o produto","vinculado ao vídeo ↓")):
        d.text((470,1225+i*49),line,font=ImageFont.truetype(FONT,38),fill=INK,anchor="mm")
    im.save(path)

def main():
    p=argparse.ArgumentParser()
    p.add_argument("input",type=Path);p.add_argument("--title",required=True)
    p.add_argument("--item-id",required=True);p.add_argument("--shop-id",required=True)
    p.add_argument("--output",type=Path,default=Path("shopee-video-final"))
    p.add_argument("--confirm-original",action="store_true")
    a=p.parse_args()
    if not a.confirm_original: p.error("Confirme que a gravação é original e corresponde ao produto.")
    if not a.item_id.isdigit() or not a.shop_id.isdigit():p.error("IDs devem ser numéricos.")
    title=" ".join(a.title.split())[:180]
    if not title:p.error("Título vazio.")
    secs=min(duration(a.input),18.0)
    if secs<3:p.error("A gravação precisa ter pelo menos 3 segundos.")
    a.output.mkdir(parents=True,exist_ok=True)
    output=a.output/"symba-shopee.mp4"
    with tempfile.TemporaryDirectory() as tmp:
        tmp=Path(tmp);overlay(tmp/"brand.png",title);cta(tmp/"cta.png")
        renderer=Path(__file__).with_name("reel-art-v2.py")
        spec=importlib.util.spec_from_file_location("reel_audio",renderer)
        mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
        music=mod.audio({},tmp)
        filtergraph=("[0:v]scale=1080:1920:force_original_aspect_ratio=decrease,"
                     "pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=0x211d18,setsar=1,fps=30[v];"
                     "[v][1:v]overlay=0:0[v1];[v1][2:v]overlay=0:0:enable='gte(t,"+str(max(0,secs-3))+")'[out]")
        cmd=["ffmpeg","-hide_banner","-loglevel","error","-y","-i",str(a.input),"-i",str(tmp/"brand.png"),"-i",str(tmp/"cta.png"),"-i",str(music),"-filter_complex_threads","1","-filter_complex",filtergraph,"-map","[out]","-map","3:a:0","-t",str(secs),"-c:v","libx264","-threads","2","-preset","fast","-crf","23","-pix_fmt","yuv420p","-c:a","aac","-ar","48000","-ac","2","-af","afade=t=out:st="+str(max(0,secs-.5))+":d=0.5","-movflags","+faststart",str(output)]
        subprocess.run(cmd,check=True)
    (a.output/"legenda.txt").write_text("Achadinho Symba: "+title+". Confira o produto marcado no vídeo. Publicidade: posso receber comissão. #achadinhos #shopee\n",encoding="utf-8")
    (a.output/"produto.txt").write_text("Loja: "+a.shop_id+"\nProduto: "+a.item_id+"\nConfira o item e a disponibilidade no app antes de publicar.\n",encoding="utf-8")
    print("Vídeo e legenda preparados. Nenhuma publicação enviada.")

if __name__=="__main__":main()
