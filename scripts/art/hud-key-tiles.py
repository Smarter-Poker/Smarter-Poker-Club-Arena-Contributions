"""Paint the Smarter HUD table tiles (2026-12-07) on the time bank's chrome frame.

Run from the repo root: python3 scripts/art/hud-key-tiles.py public/assets/club-buttons
Needs Pillow and Poppins Bold (FONT). Writes hud-key-{on,off,vip,live}-{black,blue}-v1.webp.
"""
import sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter
SRC='public/assets/club-buttons/timebank-centered-%s-v1.webp'
FONT='/usr/share/fonts/truetype/google-fonts/Poppins-Bold.ttf'
def blank(skin):
    im=Image.open(SRC%skin).convert('RGBA'); px=im.load()
    # erase the stopwatch: rebuild every row of the glyph box from the clean face at the left and right edges
    for y in range(50,200):
        L=[px[x,y] for x in range(52,64)]; R=[px[x,y] for x in range(196,206)]
        a=[sum(c[i] for c in L)/len(L) for i in range(4)]; b=[sum(c[i] for c in R)/len(R) for i in range(4)]
        for x in range(64,196):
            t=(x-64)/132
            px[x,y]=tuple(int(a[i]*(1-t)+b[i]*t) for i in range(4))
    return im
def text_layer(size, txt, fontsize, cy, top, bot):
    f=ImageFont.truetype(FONT,fontsize)
    mask=Image.new('L',size,0); d=ImageDraw.Draw(mask)
    w=d.textlength(txt,font=f); bb=d.textbbox((0,0),txt,font=f); h=bb[3]-bb[1]
    x=(size[0]-w)/2; y=cy-h/2-bb[1]
    d.text((x,y),txt,font=f,fill=255)
    grad=Image.new('RGBA',size)
    gd=ImageDraw.Draw(grad)
    y0=int(cy-h/2); y1=int(cy+h/2)
    for yy in range(size[1]):
        t=min(1,max(0,(yy-y0)/max(1,(y1-y0))))
        gd.line([(0,yy),(size[0],yy)],fill=tuple(int(top[i]*(1-t)+bot[i]*t) for i in range(3))+(255,))
    return mask, grad
def tile(skin, state):
    im=blank(skin)
    if skin=='black': top,bot,stop,sbot=(236,239,242),(150,156,163),(205,210,216),(140,146,152)
    else: top,bot,stop,sbot=(200,228,255),(110,165,235),(170,210,255),(95,150,225)
    lit={'on':((150,215,255),(60,150,240)),'live':((255,190,150),(235,110,70))}.get(state)
    for txt,fs,cy,(a,b) in (('HUD',64,112,(top,bot)),(state.upper(),34,162,lit or (stop,sbot))):
        mask,grad=text_layer(im.size,txt,fs,cy,a,b)
        shadow=Image.new('RGBA',im.size,(0,0,0,0)); shadow.putalpha(mask.filter(ImageFilter.GaussianBlur(2)).point(lambda v:int(v*0.8)))
        sh=Image.new('RGBA',im.size,(0,0,0,0)); sh.paste(shadow,(0,3))
        im=Image.alpha_composite(im,sh)
        glyph=grad.copy(); glyph.putalpha(mask)
        im=Image.alpha_composite(im,glyph)
    return im
out=sys.argv[1]
for skin in ('black','blue'):
    for st in ('on','off','vip','live'):
        tile(skin,st).save(f'{out}/hud-key-{st}-{skin}-v1.webp','WEBP',quality=92,method=6)
print('ok')
