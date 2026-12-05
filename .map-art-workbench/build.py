from pathlib import Path
from collections import defaultdict
from array import array
from math import atan2, cos, sin, sqrt, hypot, tau
from io import BytesIO
import json
import re
import struct
import random
from PIL import Image, ImageDraw, ImageFilter, ImageChops, ImageFont, ImageOps

ROOT = Path("content/maps")
WORK = Path(".map-art-workbench")
UP = (0, 1, 0)


def vec_add(a, b):
    return tuple(x+y for x, y in zip(a, b))


def vec_sub(a, b):
    return tuple(x-y for x, y in zip(a, b))


def mul(a, factor):
    return tuple(x*factor for x in a)


def cross(a, b):
    return a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]


def unit(a):
    length = sqrt(sum(x*x for x in a))
    return mul(a, 1/length) if length else UP


def chunks(values, width):
    return zip(*[iter(values)]*width)


def jpeg(im, quality=89):
    buffer = BytesIO()
    im.save(buffer, "JPEG", quality=quality, subsampling=0, optimize=True)
    return buffer.getvalue()


class Glb:
    def __init__(self, path):
        raw = path.read_bytes()
        assert raw[:8] == b'glTF\x02\x00\x00\x00'
        boundary = 20+struct.unpack_from('<I', raw, 12)[0]
        self.doc = json.loads(raw[20:boundary])
        self.data = bytearray(raw[boundary+8:])
        self.markers = self.marker_signature()

    def buffer_view(self, index):
        view = self.doc["bufferViews"][index]
        start = view.get("byteOffset", 0)
        return self.data[start:start+view["byteLength"]]

    def read(self, index):
        source = self.doc["accessors"][index]
        view = self.doc["bufferViews"][source["bufferView"]]
        fmt, size = {5121:('B',1),5123:('H',2),5125:('I',4),5126:('f',4)}[source["componentType"]]
        width = {"SCALAR":1,"VEC2":2,"VEC3":3}[source["type"]]
        stride = view.get("byteStride", width*size)
        raw = self.buffer_view(source["bufferView"])
        start = source.get("byteOffset", 0)
        return [struct.unpack_from('<'+fmt*width, raw, start+stride*k) for k in range(source["count"])]

    def append(self, key, value):
        self.doc[key].append(value)
        return len(self.doc[key])-1

    def view(self, data, **fields):
        self.data.extend(b'\0'*(-len(self.data)%4))
        index = self.append("bufferViews",dict(buffer=0, byteOffset=len(self.data), byteLength=len(data), **fields))
        self.data.extend(data)
        return index

    def accessor(self, values, width, component=5126, bounded=False):
        fmt = {5126:'f',5123:'H',5125:'I'}[component]
        serial = array(fmt, (x for v in values for x in v) if width>1 else values)
        index = self.view(serial.tobytes(), target=34962 if component==5126 else 34963)
        source = dict(bufferView=index, componentType=component, count=len(values), type='SCALAR' if width==1 else f'VEC{width}')
        if bounded:
            floats = list(chunks(serial, width))
            source.update(min=[min(v) for v in zip(*floats)], max=[max(v) for v in zip(*floats)])
        return self.append("accessors", source)

    def texture(self, name, bytes_, clamp=False):
        image = self.append("images",dict(name=name, mimeType="image/jpeg", bufferView=self.view(bytes_)))
        mode = 33071 if clamp else 10497
        sampler = dict(magFilter=9729,minFilter=9987,wrapS=mode,wrapT=mode)
        if sampler not in self.doc["samplers"]:
            self.append("samplers",sampler)
        return self.append("textures",dict(source=image,sampler=self.doc["samplers"].index(sampler)))

    def material(self, name, color=(1,1,1), *, texture=None, rough=.75, metal=0):
        pbr = dict(baseColorFactor=[*color,1],roughnessFactor=rough,metallicFactor=metal)
        if texture is not None:
            pbr["baseColorTexture"] = dict(index=texture)
        return self.append("materials",dict(name=name,pbrMetallicRoughness=pbr))

    def primitive(self, positions, normals, uvs, indices, material):
        return dict(attributes=dict(POSITION=self.accessor(positions,3,bounded=True),
                                    NORMAL=self.accessor(normals,3),
                                    TEXCOORD_0=self.accessor(uvs,2)),
                    indices=self.accessor(indices,1,5123 if len(positions)<65536 else 5125),
                    material=material)

    def mesh(self, name):
        node = next(node for node in self.doc["nodes"] if node.get("name")==name)
        return self.doc["meshes"][node["mesh"]]

    def add_mesh(self, name, primitives):
        mesh = self.append("meshes",dict(name=name,primitives=primitives))
        index = self.append("nodes",dict(name=name,mesh=mesh))
        self.doc["scenes"][self.doc["scene"]]["nodes"].append(index)

    def mat(self, name):
        return next(mat for mat in self.doc["materials"] if mat["name"]==name)

    def marker_signature(self):
        result = {}
        marker = re.compile(r"^(COLBOX|COLMESH|COL|HAZARD|SOLID|PROP|SPAWN|CENTER|TAXI_PICKUP|TAXI_DROPOFF)([_.]|$)")
        for node in self.doc["nodes"]:
            if not marker.match(node.get("name","")):
                continue
            signature = [node]
            if "mesh" in node:
                for p in self.doc["meshes"][node["mesh"]]["primitives"]:
                    signature.append(self.read(p["attributes"]["POSITION"]))
                    if "indices" in p:
                        signature.append(self.read(p["indices"]))
            result[node["name"]] = signature
        return result

    def write(self, path):
        def trim(key, uses):
            refs = sorted({owner[field] for owner,field in uses})
            ids = {old:new for new,old in enumerate(refs)}
            self.doc[key] = [self.doc[key][i] for i in refs]
            for owner,field in uses:
                owner[field] = ids[owner[field]]

        all_p = [p for m in self.doc["meshes"] for p in m["primitives"]]
        trim("materials",[(p,"material") for p in all_p if "material" in p])
        texture_refs = []
        for mat in self.doc["materials"]:
            for holder in (mat,mat["pbrMetallicRoughness"]):
                texture_refs.extend((value,"index") for key,value in holder.items() if key.endswith("Texture"))
        trim("textures",texture_refs)
        trim("images",[(t,"source") for t in self.doc["textures"]])
        trim("samplers",[(t,"sampler") for t in self.doc["textures"]])
        trim("accessors",[(p,"indices") for p in all_p if "indices" in p]
             +[(p["attributes"],key) for p in all_p for key in p["attributes"]])
        trim("bufferViews",[(v,"bufferView") for v in self.doc["accessors"]+self.doc["images"]])
        out = bytearray()
        for i,view in enumerate(self.doc["bufferViews"]):
            segment = self.buffer_view(i)
            out.extend(b'\0'*(-len(out)%4))
            view["byteOffset"] = len(out)
            out.extend(segment)
        out.extend(b'\0'*(-len(out)%4))
        self.doc["buffers"][0]["byteLength"] = len(out)
        header = json.dumps(self.doc,separators=(',',':')).encode()
        header += b' '*(-len(header)%4)
        container = struct.pack('<4sIII4s', b'glTF', 2, 28+len(header)+len(out), len(header), b'JSON')
        path.write_bytes(container+header+struct.pack('<I4s',len(out),b'BIN\0')+out)
        verified = Glb(path)
        assert verified.markers == self.markers, f"Collider or marker changed: {path}"
        for item in verified.doc["images"]:
            Image.open(BytesIO(verified.buffer_view(item["bufferView"]))).verify()
        print(f"{path}: verified {len(self.markers)} unchanged gameplay nodes and {len(verified.doc['images'])} images")


class Geometry:
    def __init__(self):
        self.pos, self.normals, self.uv, self.indices = [], [], [], []

    def face(self, verts, uv=None):
        start = len(self.pos)
        self.pos.extend(verts)
        normal = unit(cross(vec_sub(verts[1],verts[0]),vec_sub(verts[2],verts[0])))
        self.normals.extend([normal]*len(verts))
        self.uv.extend(uv or [(0,1),(1,1),(1,0),(0,0)][:len(verts)])
        for i in range(1,len(verts)-1):
            self.indices.extend([start,start+i,start+i+1])

    def box(self, center, size, right=(1,0,0)):
        x = mul(right,size[0]/2)
        y = mul(UP,size[1]/2)
        z = mul(cross(right,UP),size[2]/2)
        signs = [(-1,-1,-1),(1,-1,-1),(1,1,-1),(-1,1,-1),(-1,-1,1),(1,-1,1),(1,1,1),(-1,1,1)]
        vertices = [vec_add(center,vec_add(mul(x,a),vec_add(mul(y,b),mul(z,c)))) for a,b,c in signs]
        for face in [(0,3,2,1),(4,5,6,7),(0,1,5,4),(3,7,6,2),(0,4,7,3),(1,2,6,5)]:
            self.face([vertices[i] for i in face])

    def primitive(self, glb, material):
        return glb.primitive(self.pos,self.normals,self.uv,self.indices,material)


from urllib.request import urlopen

FONT_DIR = WORK/"fonts"
FONT_MANIFEST = json.loads((WORK/"fonts.json").read_text())
FONT_DIR.mkdir(exist_ok=True)
for key, font in FONT_MANIFEST.items():
    with urlopen(font["url"],timeout=25) as response:
        (FONT_DIR/(key+".ttf")).write_bytes(response.read())


def words(draw, center, value, color, width, height, face="sans", shadow=None, stroke=0):
    path = FONT_DIR/(face+".ttf")
    axes = FONT_MANIFEST[face]["axes"]
    for size in range(153,11,-3):
        font = ImageFont.truetype(str(path),size)
        if axes:
            font.set_variation_by_axes(axes)
        x0,y0,x1,y1 = font.getbbox(value)
        if x1-x0 <= width and y1-y0 <= height:
            break
    position = (center[0]-(x0+x1)/2,center[1]-(y0+y1)/2)
    if shadow:
        draw.text((position[0]+4,position[1]+5),value,font=font,fill=shadow,stroke_width=stroke)
    draw.text(position,value,font=font,fill=color,stroke_width=stroke)


def mark(d, style, x, y, size, bg, fg, accent):
    def polygon(coords, fill=fg):
        d.polygon([(x+px*size,y+py*size) for px,py in coords],fill=fill)
    def line(coords, fill=fg, width=.075):
        d.line([(x+px*size,y+py*size) for px,py in coords],fill=fill,width=max(1,int(width*size)),joint="curve")
    def circle(px,py,r,fill=fg,outline=None):
        d.ellipse((x+(px-r)*size,y+(py-r)*size,x+(px+r)*size,y+(py+r)*size),
                  fill=fill,outline=outline,width=max(1,round(size*.062)))
    if style=="record":
        circle(0,0,.93,fg); circle(0,0,.83,bg)
        for r in (.67,.53):
            circle(0,0,r,None,accent)
        circle(0,0,.31,accent); circle(0,0,.08,bg)
    elif style=="arcade":
        polygon([(-.97,.3),(.97,.3),(.81,.73),(-.8,.73)])
        line([(0,.35),(-.25,-.53)],accent,.18); circle(-.25,-.58,.27,accent)
        circle(.56,.45,.105,bg)
    elif style in ("audio","photo","video"):
        polygon([(-.91,-.53),(.91,-.53),(.91,.56),(-.91,.56)])
        if style=="photo":
            polygon([(-.75,-.52),(-.65,-.78),(-.2,-.78),(-.12,-.52)])
            circle(.07,.02,.42,bg); circle(.07,.02,.26,accent)
        elif style=="video":
            for px in (-.49,.49):
                circle(px,0,.27,bg); circle(px,0,.10,accent)
            line([(-.44,.35),(.44,.35)],bg)
        else:
            polygon([(-.72,-.22),(.73,-.22),(.73,.25),(-.72,.25)],bg)
            for i in range(7):
                line([(-.58+.19*i,.13),(-.58+.19*i,-.1)],accent,.04)
    elif style in ("sun","glamour"):
        if style=="sun":
            circle(0,0,.59,fg)
            for i in range(12):
                a=tau*i/12
                line([(cos(a)*.73,sin(a)*.73),(cos(a)*.95,sin(a)*.95)],accent,.07)
        else:
            polygon([(0,-.89),(.14,-.17),(.73,0),(.14,.17),(0,.89),(-.14,.17),(-.73,0),(-.14,-.17)])
            circle(.6,-.54,.09,accent)
    elif style in ("pizza","taco","grill","pretzel"):
        if style=="pizza":
            polygon([(-.92,-.63),(.92,-.63),(0,.94)])
            line([(-.83,-.65),(.83,-.65)],accent,.18)
            for p in [(-.34,-.34),(.38,-.29),(0,.25)]:
                circle(*p,.14,bg)
        elif style=="taco":
            d.pieslice((x-.91*size,y-.64*size,x+.91*size,y+1.18*size),180,360,fill=fg)
            line([(-.91,.28),(.91,.28)],accent,.13)
            for p in [(-.42,.08),(0,-.25),(.41,.09)]:
                circle(*p,.08,bg)
        elif style=="grill":
            polygon([(-.93,.25),(.93,.25),(.64,.71),(-.64,.71)])
            for px in (-.51,0,.51):
                line([(px,-.65),(px-.15,-.45),(px+.12,-.21),(px,.02)],accent,.12)
        else:
            for px in (-.34,.34):
                circle(px,-.25,.49,None,fg)
            line([(-.78,-.16),(-.55,.51),(0,.69),(.55,.51),(.78,-.16)],accent,.14)
            line([(-.59,.45),(.67,-.37)]); line([(.59,.45),(-.67,-.37)])
    elif style=="bowling":
        circle(-.30,.2,.62)
        for p in [(-.49,.02),(-.19,-.04),(-.13,.20)]:
            circle(*p,.08,bg)
        polygon([(.39,.72),(.38,.21),(.53,-.49),(.53,-.81),(.75,-.81),(.75,-.5),(.94,.26),(.91,.71)],accent)
        line([(.52,-.39),(.75,-.39)],bg)
    elif style in ("bank","anchor","badge","stamp"):
        if style in ("bank","anchor"):
            polygon([(-.91,-.24),(0,-.76),(.91,-.24)])
            for px in (-.55,0,.55):
                line([(px,-.13),(px,.55)],accent,.15)
            line([(-.92,.67),(.92,.67)])
        else:
            polygon([(-.78,-.60),(0,-.81),(.78,-.60),(.68,.33),(0,.85),(-.68,.33)])
            polygon([(0,-.39),(.12,-.10),(.43,-.08),(.21,.15),(.26,.45),(0,.29),(-.26,.45),(-.21,.15),(-.43,-.08),(-.12,-.10)],bg)
    elif style in ("speed","way","wave"):
        for dy in (-.46,0,.46):
            if style=="wave":
                line([(i/20-.9,dy+.16*sin(i*tau/20)) for i in range(37)],fg if dy==0 else accent,.09)
            else:
                polygon([(-.89,dy-.14),(.35,dy-.14),(.91,dy+.14),(-.68,dy+.14)],fg if dy==0 else accent)
    elif style=="clock":
        circle(0,0,.83,None,fg)
        line([(0,-.57),(0,0),(.43,.23)],accent,.1)
    elif style=="book":
        polygon([(-.88,-.5),(-.18,-.42),(0,-.22),(.18,-.42),(.88,-.5),(.88,.53),(.15,.61),(0,.71),(-.15,.61),(-.88,.53)])
        line([(0,-.2),(0,.57)],bg)
    elif style=="furniture":
        d.rectangle((x-size*.86,y-size*.56,x+size*.86,y+size*.48),outline=fg,width=int(size*.08))
        line([(-.82,-.02),(.82,-.02)]); line([(-.73,.48),(-.73,.65)]); line([(.73,.48),(.73,.65)])
        for px in (-.37,.37):
            circle(px,-.29,.08,accent); circle(px,.21,.08,accent)
    elif style=="shears":
        for px in (-.32,.32):
            circle(px,.42,.26,None,fg)
        line([(-.20,.22),(.69,-.70)],accent,.14)
        line([(.20,.22),(-.69,-.70)],accent,.14)
    elif style=="jewel":
        polygon([(-.91,-.29),(-.59,-.60),(.59,-.60),(.91,-.29),(0,.78)])
        line([(-.9,-.29),(.9,-.29)],bg)
        line([(-.44,-.6),(0,.73),(.44,-.6)],bg)
    else:
        polygon([(-.85,.48),(-.54,-.55),(.14,.31)]); circle(.58,-.27,.3,accent)
        polygon([(.33,.44),(.85,.52),(.57,.87)],accent)


def storefront(bay, seed):
    bg,fg,ac = bay["colors"]
    style,title,strap = (bay[key] for key in ("style","title","strap"))
    im = Image.new("RGB",(1024,320),bg)
    d = ImageDraw.Draw(im)
    d.rectangle((0,0,1023,319),outline="#352d2a",width=14)
    d.rectangle((24,24,999,295),outline=ac,width=3)
    if style in ("anchor","serif","script","glamour","liquor"):
        d.rectangle((34,34,989,285),outline=fg,width=1)
        for x in (45,979):
            for y in (45,275):
                d.polygon(((x-8,y),(x,y-8),(x+8,y),(x,y+8)),fill=ac)
        face = "script" if style=="script" else "fashion" if style in ("glamour","liquor") else "serif"
        words(d,(512,120),title.title() if style=="script" else title,fg,906,118,face,"#322a2c")
        d.line((185,191,839,191),fill=ac,width=3)
        words(d,(512,231),strap,fg,885,40,"caption")
    elif style in ("audio","photo","video","arcade","clock","speed","record","wave"):
        d.polygon(((27,31),(263,31),(214,289),(27,289)),fill=ac)
        for y in (64,99,255):
            d.line((32,y,202,y),fill=bg,width=2)
        d.ellipse((61,86,197,220),fill=bg)
        mark(d,style,129,151,49,bg,fg,ac)
        face = {"speed":"slant","clock":"mono","photo":"narrow","arcade":"arcade","audio":"arcade","video":"rounded","wave":"rounded"}.get(style,"sans")
        words(d,(612,122),title,fg,678,117,face,ac if style in ("arcade","speed","record") else None)
        words(d,(612,219),strap,fg,668,35,"label")
    elif style in ("pizza","checker","sun","taco","grill","bowling"):
        for x in range(34,988,32):
            d.rectangle((x,33,x+15,46),fill=ac)
            d.rectangle((x,274,x+15,287),fill=ac)
        d.rounded_rectangle((54,60,230,260),radius=38,outline=fg,width=4)
        mark(d,style,142,155,64,bg,fg,ac)
        words(d,(614,119),title,fg,701,104,"rounded" if style in ("sun","pizza","bowling") else "sans",ac)
        d.rounded_rectangle((275,183,952,249),radius=4,fill=fg)
        words(d,(614,216),strap,bg,642,35,"narrow")
    else:
        mark(d,style,129,151,65,bg,fg,ac)
        d.line((212,69,212,246),fill=ac,width=2)
        face = "serif" if style in ("bank","jewel","book","furniture","stamp") else "script" if style in ("shears","pretzel") else "narrow" if style in ("badge","way") else "rounded" if style=="confetti" else "sans"
        words(d,(588,125),title.title() if face=="script" else title,fg,717,112,face,
              ac if style=="confetti" else None)
        words(d,(588,216),strap,fg,715,38,"caption")
    rng = random.Random(seed+101)
    if bay["status"]:
        paper = Image.new("RGBA",(220,57),"#dfc9a6")
        p = ImageDraw.Draw(paper)
        p.rectangle((4,4,215,52),outline="#845348",width=2)
        words(p,(110,28),bay["status"],"#61362e",194,29,"label")
        paper = paper.rotate(rng.uniform(-4.5,4.5),resample=Image.Resampling.BICUBIC,expand=True)
        im.paste(paper,(1024-paper.width-41,320-paper.height-15),paper)
    cloud = Image.new("L",(64,20))
    cloud.putdata([rng.randrange(8,43) for _ in range(1280)])
    veil = cloud.resize(im.size,Image.Resampling.BICUBIC).filter(ImageFilter.GaussianBlur(9))
    im = Image.composite(Image.new("RGB",im.size,"#b6a68b"),im,veil)
    wear = Image.new("RGBA",im.size)
    p = ImageDraw.Draw(wear)
    for i in range(110):
        x,y = rng.randrange(1024),rng.randrange(320)
        if x>220 and 75<y<239 and rng.random()<.8:
            continue
        p.line((x,y,x+rng.randint(-1,2),y+rng.randint(1,12)),fill=(195,180,147,rng.randint(12,48)))
    for x in (17,1006):
        for y in (17,302):
            p.ellipse((x-3,y-3,x+3,y+3),fill=(26,25,31,170))
            p.line((x-2,y,x+2,y),fill=(207,196,173,159))
    return Image.alpha_composite(im.convert("RGBA"),wear).convert("RGB")


def sign_art(root, bays):
    output = root/"textures"/"storefronts"
    output.mkdir(parents=True,exist_ok=True)
    width,height = 4096,1024
    atlas = Image.new("RGB",(width,height),"#37302c")
    items = []
    for i,bay in enumerate(bays):
        art = storefront(bay,i)
        if bay["retail"]:
            (output/(bay["slug"]+".jpg")).write_bytes(jpeg(art,90))
        x,y = i%8*512,i//8*168
        tile = art.resize((496,154),Image.Resampling.LANCZOS)
        atlas.paste(tile,(x+8,y+7))
        atlas.paste(tile.crop((0,0,496,1)).resize((496,7)),(x+8,y))
        atlas.paste(tile.crop((0,153,496,154)).resize((496,7)),(x+8,y+161))
        atlas.paste(tile.crop((0,0,1,154)).resize((8,154)),(x,y+7))
        atlas.paste(tile.crop((495,0,496,154)).resize((8,154)),(x+504,y+7))
        items.append((bay,((x+9)/width,(y+8)/height,(x+503)/width,(y+160)/height)))
    assert len(list(output.glob("*.jpg")))==40
    return jpeg(atlas),items


def noise(size, cells, seed):
    rng = random.Random(seed)
    control = Image.new("L",(cells,cells))
    control.putdata([rng.randrange(256) for _ in range(cells*cells)])
    mosaic = Image.new("L",(cells*3,cells*3))
    for y in range(3):
        for x in range(3):
            mosaic.paste(control,(x*cells,y*cells))
    return mosaic.resize((size*3,size*3),Image.Resampling.BICUBIC).crop((size,size,size*2,size*2))


def edge_blend(im, margin=55):
    w,h = im.size
    for axis in (0,1):
        mask = Image.new("L",(w,h))
        d = ImageDraw.Draw(mask)
        for i in range(margin):
            strength = round(127*(1-i/margin)**2)
            if axis==0:
                d.line((i,0,i,h),fill=strength)
                d.line((w-1-i,0,w-1-i,h),fill=strength)
            else:
                d.line((0,i,w,i),fill=strength)
                d.line((0,h-1-i,w,h-1-i),fill=strength)
        im = Image.composite(ImageOps.mirror(im) if axis==0 else ImageOps.flip(im),im,mask)
    return im


def relief(im, strength):
    h = im.convert("L").filter(ImageFilter.GaussianBlur(.65))
    dx = ImageChops.subtract(ImageChops.offset(h,1,0),ImageChops.offset(h,-1,0),scale=1/strength,offset=128)
    dy = ImageChops.subtract(ImageChops.offset(h,0,-1),ImageChops.offset(h,0,1),scale=1/strength,offset=128)
    return jpeg(Image.merge("RGB",(dx,dy,Image.new("L",h.size,252))))


def packed(im, rough, metal, variation):
    l = im.convert("L")
    rm = l.point(lambda v: max(8,min(255,round(rough+(v-128)*variation/128))))
    return jpeg(Image.merge("RGB",(Image.new("L",l.size,255),rm,Image.new("L",l.size,metal))),85)


def surface(g,name,im,*,strength=1.2,rough=222,metal=0,variation=38):
    mat = g.mat(name)
    pbr = mat["pbrMetallicRoughness"]
    pbr.update(baseColorTexture=dict(index=g.texture(name+"_albedo",jpeg(im))),
               metallicFactor=1 if metal else 0,roughnessFactor=1,
               metallicRoughnessTexture=dict(index=g.texture(name+"_roughness",packed(im,rough,metal,variation))))
    if strength:
        mat["normalTexture"] = dict(index=g.texture(name+"_normal",relief(im,strength)),scale=.80)


def terrazzo():
    rng = random.Random(71)
    grain = noise(512,32,71).point(lambda v: int(201+v*.125))
    im = ImageOps.colorize(grain,(43,44,41),(230,217,193))
    d = ImageDraw.Draw(im)
    colors = ['#9e9690','#a39c83','#e6dcc7','#a67465','#e3d2b6','#7a7b73','#94988a','#c2a287']
    for i in range(11800):
        x,y = rng.randrange(512),rng.randrange(512)
        sx,sy = rng.choices([1,2,3,5,8],[39,36,15,9,1],k=2)
        d.polygon([(x-sx,y),(x-.4*sx,y-sy),(x+sx,y-.3*sy),(x+.5*sx,y+sy),(x,y+.75*sy)],
                  fill=rng.choices(colors,[1,4,5,1,6,1,2,2])[0])
    im = edge_blend(im,36)
    d = ImageDraw.Draw(im)
    for i in (0,128,256,384):
        d.line((i,0,i,511),fill="#847b69")
        d.line((0,i,511,i),fill="#847b69")
        d.line((i+1,0,i+1,511),fill="#c0a98b")
        d.line((0,i+1,511,i+1),fill="#c0a98b")
    return im


def ceiling():
    rng = random.Random(611)
    fine = Image.blend(noise(512,64,19),noise(512,128,23),.5)
    im = ImageOps.colorize(Image.blend(fine,noise(512,14,67),.35),"#807c6f","#dbd2bb")
    d = ImageDraw.Draw(im)
    for i in range(4400):
        x,y = rng.randrange(512),rng.randrange(512)
        d.line((x,y,x+rng.randint(0,2),y),fill=rng.choice(["#9c917b","#7e7564","#c4b89f"]))
    for p in (0,128,256,384,511):
        d.line((p,0,p,511),fill="#77776c",width=3)
        d.line((0,p,511,p),fill="#77776c",width=2)
    stain = Image.new("RGBA",im.size)
    w = ImageDraw.Draw(stain)
    for i in range(17):
        x,y = rng.randrange(25,480),rng.randrange(25,480)
        r = rng.randrange(6,37)
        w.ellipse((x-r,y-r/2,x+r,y+r/2),fill=(93,59,38,rng.randint(16,75)))
    return Image.alpha_composite(im.convert("RGBA"),stain.filter(ImageFilter.GaussianBlur(4))).convert("RGB")


def dirty_glass():
    base = ImageOps.colorize(noise(256,18,77),"#283133","#52615e")
    streaks = Image.new("RGBA",base.size)
    d = ImageDraw.Draw(streaks)
    rng = random.Random(9)
    for i in range(95):
        x,y = rng.randrange(256),rng.randrange(256)
        d.line((x,y,x+rng.choice([0,0,0,1]),y+rng.randint(4,69)),
               fill=(145,138,117,rng.randint(12,58)),width=rng.choice([1,2,4]))
    return edge_blend(Image.alpha_composite(base.convert("RGBA"),streaks.filter(ImageFilter.GaussianBlur(1))).convert("RGB"),20)


def shutter():
    base = ImageOps.colorize(noise(256,22,32),"#4c4841","#b7ada0")
    slats = Image.new("RGBA",base.size)
    d = ImageDraw.Draw(slats)
    for y in range(0,256,16):
        d.line((0,y,256,y),fill=(40,37,36,160),width=2)
        d.line((0,y+2,256,y+2),fill=(226,208,181,90),width=2)
    return Image.alpha_composite(base.convert("RGBA"),slats).convert("RGB")


def sign_point(bay):
    along,y,depth = (bay[key] for key in ("along","y","depth"))
    direction = bay["facing"]
    if bay["axis"]==2:
        return (along,y,depth),(direction,0,0)
    return (depth,y,along),(0,0,direction)


def install_fascias(g,root,bays):
    atlas,tiles = sign_art(root,bays)
    sign = g.material("Galleria aged sign faces",texture=g.texture("Galleria retail and wayfinding",atlas,clamp=True),rough=.62)
    sign_mat = g.doc["materials"][sign]
    sign_mat["emissiveTexture"] = sign_mat["pbrMetallicRoughness"]["baseColorTexture"].copy()
    sign_mat["emissiveFactor"] = [.095,.086,.070]
    frame = g.material("Galleria anodized bronze",(.18,.12,.073),rough=.47,metal=.53)
    bezel = g.material("Galleria ivory fascia inlay",(.54,.43,.28),rough=.54,metal=.3)
    art, surrounds, edges = Geometry(),Geometry(),Geometry()
    for bay, rect in tiles:
        span,height = (bay[key] for key in ("span","height"))
        center,right = sign_point(bay)
        facing = cross(right,UP)
        surrounds.box(vec_add(center,mul(facing,-.048)),(span+.18,height+.15,.18),right)
        edges.box(vec_add(center,mul(facing,.027)),(span+.06,height+.056,.048),right)
        front = vec_add(center,mul(facing,.057))
        p = [vec_add(front,vec_add(mul(right,x*span/2),(0,y*height/2,0))) for x,y in ((-1,-1),(1,-1),(1,1),(-1,1))]
        u0,v0,u1,v1 = rect
        art.face(p,[(u0,v1),(u1,v1),(u1,v0),(u0,v0)])
    g.mesh("signs")["primitives"] = [art.primitive(g,sign),surrounds.primitive(g,frame),edges.primitive(g,bezel)]


def finish_storefronts(g,bays):
    source = g.mesh("glass")["primitives"][0]
    panes = g.read(source["attributes"]["POSITION"])
    bronze = g.material("Galleria bronze glazing bars",(.125,.14,.133),rough=.43,metal=.58)
    ceramic = g.material("Galleria scuffed ceramic kickplates",(.06,.093,.093),rough=.65,metal=.13)
    roller = g.material("Galleria fluted security shutters",texture=g.texture("DM_security_shutter",jpeg(shutter(),90)),rough=.68,metal=.33)
    bars, toes, gates = Geometry(), Geometry(), Geometry()
    for pane in chunks(panes,24):
        a,b,c = [(min(q),max(q)) for q in zip(*pane)]
        axis = 0 if a[1]-a[0]<c[1]-c[0] else 2
        if min(a[1]-a[0],c[1]-c[0])>.205:
            raise ValueError("Expected glazed panels to be separate cuboids")
        mid = tuple((u+v)/2 for u,v in (a,b,c))
        along, depth = mid[2-axis],mid[axis]
        candidates = [q for q in bays if q["axis"]==axis and abs(q["depth"]-depth)<.35]
        nearest = min(candidates,key=lambda q: abs(q["along"]-along)+abs(q["y"]-mid[1])*1.4,default=None)
        if nearest is None or abs(nearest["along"]-along)>3.6 or abs(nearest["y"]-mid[1])>5.2:
            continue
        _,right = sign_point(nearest)
        direction = cross(right,UP)
        center = vec_add(mid,mul(direction,.131))
        limits = (a,b,c)[2-axis]
        width = limits[1]-limits[0]
        height = b[1]-b[0]
        for y in (b[0]+.06,b[1]-.06,b[0]+.60):
            bars.box((center[0],y,center[2]),(width,.098,.088),right)
        for j in range(5):
            offset = (j/4-.5)*(width-.10)
            bars.box(vec_add(center,mul(right,offset)),(.076,height,.096),right)
        toes.box((center[0],b[0]+.26,center[2]),(width-.15,.34,.034),right)
        if nearest["status"]:
            face = vec_add(center,mul(direction,.006))
            points = [vec_add(face,vec_add(mul(right,x*(width-.28)/2),(0,y*(height-.24)/2,0))) for x,y in ((-1,-1),(1,-1),(1,1),(-1,1))]
            repeat = (height-.24)/2.35
            gates.face(points,[(0,repeat),(width/4,repeat),(width/4,0),(0,0)])
            bars.box((center[0],b[1]-.13,center[2]),(width-.1,.2,.19),right)
    g.add_mesh("Storefront mullions and security gates",[bars.primitive(g,bronze),toes.primitive(g,ceramic),gates.primitive(g,roller)])


def mall():
    root = ROOT/"dead-mall"
    file = root/"map.glb"
    g = Glb(file)
    bays = json.loads((WORK/"bays.json").read_text())
    surface(g,"DM_terrazzo",terrazzo(),strength=.52,rough=137)
    surface(g,"DM_ceiling",ceiling(),strength=.56,rough=242,variation=13)
    surface(g,"DM_glass",dirty_glass(),strength=0,rough=99,metal=90,variation=78)
    g.mat("DM_glass")["pbrMetallicRoughness"].pop("baseColorFactor",None)
    blended = Image.blend(noise(512,7,8),noise(512,34,10),.47)
    plaster = ImageOps.colorize(Image.blend(blended,noise(512,128,59),.16),"#96887a","#eee5d4",blackpoint=22,whitepoint=228)
    shared = g.texture("DM_plaster_albedo",jpeg(plaster))
    normal = g.texture("DM_plaster_normal",relief(plaster,.65))
    rough = g.texture("DM_plaster_roughness",packed(plaster,223,0,23))
    for shade,rgb in [("cream",(1,.94,.85)),("salmon",(.90,.50,.40)),("lilac",(.67,.54,.75)),
                      ("mint",(.62,.81,.70)),("teal",(.34,.58,.54))]:
        mat = g.mat("DM_plaster_"+shade)
        mat["pbrMetallicRoughness"].update(baseColorFactor=[*rgb,1],baseColorTexture=dict(index=shared),
                                            metallicRoughnessTexture=dict(index=rough),roughnessFactor=1)
        mat["normalTexture"] = dict(index=normal,scale=.58)
    g.mat("DM_brass")["pbrMetallicRoughness"].update(baseColorFactor=[.62,.45,.22,1],metallicFactor=.68,roughnessFactor=.48)
    g.mat("DM_beam")["pbrMetallicRoughness"]["baseColorFactor"][-1] = .037
    install_fascias(g,root,bays)
    finish_storefronts(g,[b for b in bays if b["retail"]])
    inlays = []
    for offset,width,color in [(0,.32,(.44,.22,.184)),(.32,.11,(.11,.24,.21)),(-.32,.11,(.11,.24,.21))]:
        mat = g.material("Galleria terrazzo accent",color,rough=.60)
        geom = Geometry()
        for a,b,z in [(-34,34,-28),(-34,-9,28),(7,34,28),(49,115,-7.25),(49,115,7.25)]:
            za,zb = z+offset-width/2,z+offset+width/2
            geom.face([(a,.012,zb),(b,.012,zb),(b,.012,za),(a,.012,za)])
        inlays.append(geom.primitive(g,mat))
    g.add_mesh("Terrazzo floor inlays",inlays)
    g.write(file)


def reshape_rock(g, mesh):
    primitive = mesh["primitives"][-1]
    original = g.read(primitive["attributes"]["POSITION"])
    normals = g.read(primitive["attributes"]["NORMAL"])
    indices = [x[0] for x in g.read(primitive["indices"])]
    positions, uv = [], []
    for x,y,z in original:
        theta = atan2(z,x)
        amount = max(0,min(1,(y-13)/11))
        bedding = .48*sin(y*1.8+sin(theta*5)*1.4)+.64*sin(y*.58+sin(theta*8)*.65)
        joints = .36*sin(theta*53+y*.79)+.45*sin(theta*19-y*.40)
        shift = amount*(bedding+joints)
        positions.append((x+cos(theta)*shift,y,z+sin(theta)*shift))
        uv.append(((theta/tau+.5)*90,(.43*sin(theta*11)+.29*sin(theta*19)-y)/3.6))
    smooth = [(0,0,0) for p in positions]
    welded = defaultdict(list)
    for i,(position,normal) in enumerate(zip(original,normals)):
        welded[(position,normal)].append(i)
    for a,b,c in chunks(indices,3):
        normal = cross(vec_sub(positions[b],positions[a]),vec_sub(positions[c],positions[a]))
        for i in (a,b,c):
            smooth[i] = vec_add(smooth[i],normal)
    for group in welded.values():
        value = unit(tuple(sum(smooth[i][axis] for i in group) for axis in range(3)))
        for i in group:
            smooth[i] = value if original[i][1]>13 else normals[i]
    seam_vertices = {}
    for start in range(0,len(indices),3):
        triangle = indices[start:start+3]
        u = [uv[i][0] for i in triangle]
        if max(u)-min(u)<45:
            continue
        for k,i in enumerate(triangle):
            if uv[i][0]>45:
                continue
            if i not in seam_vertices:
                seam_vertices[i] = len(positions)
                positions.append(positions[i]); smooth.append(smooth[i]); uv.append((uv[i][0]+90,uv[i][1]))
            indices[start+k] = seam_vertices[i]
    mesh["primitives"][-1] = g.primitive(positions,smooth,uv,indices,primitive["material"])


def rockfall(g, terrain):
    primitive = terrain["primitives"][-1]
    points = g.read(primitive["attributes"]["POSITION"])
    normals = g.read(primitive["attributes"]["NORMAL"])
    candidates = sorted(p for p,n in zip(points,normals) if 13.5<p[1]<36 and n[1]>.64 and hypot(p[0],p[2])>72)
    rng = random.Random(76)
    shards = Geometry()
    occupied = []
    for x,y,z in rng.sample(candidates,min(len(candidates),740)):
        if any(hypot(x-u,z-v)<1.85 for u,v in occupied):
            continue
        occupied.append((x,z))
        radius = rng.uniform(.17,.94)
        height = radius*rng.uniform(.44,.94)
        phase = rng.uniform(0,tau)
        base = [radius*rng.uniform(.64,1.12) for j in range(7)]
        rings = [
            [(x+cos(phase+j*tau/7)*r*(1 if level<2 else .58),
              y+(h+rng.uniform(-.16,.14))*height,
              z+sin(phase+j*tau/7)*r*(1 if level<2 else .64)) for j,r in enumerate(base)]
            for level,h in enumerate((-.42,.16,.67))
        ]
        for j in range(7):
            k = (j+1)%7
            for low,high in ((rings[0],rings[1]),(rings[1],rings[2])):
                face = [low[k],low[j],high[j],high[k]]
                shards.face(face,[(u*.49+w*.23,w*.25-v*.41) for u,v,w in face])
            face = [rings[2][k],rings[2][j],(x,y+height*.78,z)]
            shards.face(face,[(u*.42,w*.42) for u,v,w in face])
        if len(occupied)>=190:
            break
    if occupied:
        g.add_mesh("Talus and fractured bench rock",[shards.primitive(g,primitive["material"])])


def bolt(geo,x,y,z):
    rings = [[(x+side,y+cos(i*tau/6)*.096,z+sin(i*tau/6)*.096) for i in range(6)]
             for side in (-.07,.07)]
    front, back = rings
    geo.face(list(reversed(front)),[(0,0),(.5,0),(1,.3),(1,.7),(.5,1),(0,1)])
    for i in range(6):
        j = (i+1)%6
        geo.face([front[j],back[j],back[i],front[i]])


def crusher(g):
    mesh = g.mesh("crusher")
    dark = mesh["primitives"][0]["material"]
    industrial = {material["name"]:i for i,material in enumerate(g.doc["materials"])}
    ribs = g.material("Quarry worn cast iron",(.145,.16,.15),rough=.73,metal=.63)
    grit = noise(256,34,2)
    yellow = ImageOps.colorize(grit,"#654735","#d9af42")
    d = ImageDraw.Draw(yellow)
    for i in range(-256,512,64):
        d.polygon(((i,256),(i+26,256),(i+282,0),(i+256,0)),fill="#3d3a32")
    yellow = Image.blend(yellow,ImageOps.colorize(noise(256,52,3),"#5e5145","#ba9a5d"),.16)
    header = g.material("Quarry weathered safety stripes",
                        texture=g.texture("QP_safety_stripes",jpeg(yellow)),rough=.7,metal=.07)
    frame, hazard, structure, recess, panels = (Geometry() for i in range(5))
    for z in (4.82,11.18):
        frame.box((79,7.7,z),(7.95,6.38,.61))
        for x in (75.45,77.65,80.25,82.55):
            structure.box((x,7.61,z),(.33,6.3,.64))
        for y in (4.9,10.64):
            structure.box((79,y,z),(7.98,.48,.65))
    frame.box((79,10.88,8),(7.95,1.15,6))
    frame.box((82.7,7.36,8),(.55,6,5.67))
    frame.box((79,4.83,8),(7.95,.62,6))
    recess.box((81.75,6.75,8),(.4,3.9,5.37))
    for z in (5.14,10.86):
        structure.box((75.28,7.14,z),(.52,4.9,.66))
        for y in (5.18,6.43,7.65,9.45,10.36):
            bolt(structure,75.17,y,z)
    structure.box((75.42,9.38,8),(.8,.54,5.94))
    hazard.box((75.24,8.79,8),(5.22,.77,.45),right=(0,0,1))
    for j in range(8):
        z = 5.8+j*.63
        structure.box((76.34,7.77,z),(.96,.74,.22))
        structure.box((76.97,5.45,z),(1.52,.51,.26))
    for x in (76.55,77.45,79.9,80.8,81.7):
        structure.box((x,11.35,8),(.18,.24,5.64))
    for z in (5.7,10.3):
        panels.box((79.7,10.15,z),(5.12,.56,1.35))
    mesh["primitives"] = [frame.primitive(g,industrial["QP_rust"]), hazard.primitive(g,header),
                          structure.primitive(g,ribs), recess.primitive(g,dark),
                          panels.primitive(g,industrial["QP_paint_yellow"])]


def quarry():
    file = ROOT/"quarry-pit"/"map.glb"
    g = Glb(file)
    sheet = Image.open(WORK/"quarry-materials.png").convert("RGB")
    hw,hh = sheet.width//2,sheet.height//2
    selection = [
        ("rock",(0,0),"#777469",.14,1.32,214,0),
        ("dirt",(1,0),"#87765e",.15,.86,232,0),
        ("gravel",(0,1),"#9e998a",.14,1.24,225,0),
        ("rust",(1,1),"#596066",.18,1.09,180,125),
    ]
    for name,(x,y),color,blend,strength,rough,metal in selection:
        tex = sheet.crop((x*hw+13,y*hh+13,(x+1)*hw-13,(y+1)*hh-13))
        tex = tex.resize((512,512),Image.Resampling.LANCZOS)
        tex = edge_blend(Image.blend(tex,Image.new("RGB",tex.size,color),blend),72)
        surface(g,"QP_"+name,tex,strength=strength,rough=rough,metal=metal)
    swamp = ImageOps.colorize(Image.blend(noise(256,6,111),noise(256,21,25),.25),"#393d35","#707857",blackpoint=32,whitepoint=220)
    surface(g,"QP_water",swamp,strength=.4,rough=65)
    g.mat("QP_water")["pbrMetallicRoughness"]["baseColorFactor"] = [.61,.67,.55,1]
    for name,strength,rough in [("QP_concrete",.79,216),("QP_wood",.96,193)]:
        texture = g.mat(name)["pbrMetallicRoughness"]["baseColorTexture"]["index"]
        image = g.doc["images"][g.doc["textures"][texture]["source"]]
        tex = Image.open(BytesIO(g.buffer_view(image["bufferView"]))).convert("RGB").resize((512,512))
        surface(g,name,tex,strength=strength,rough=rough)
    paint = ImageOps.colorize(noise(256,43,72),"#726453","#e1ac50")
    surface(g,"QP_paint_yellow",paint,strength=.35,rough=164,metal=55,variation=58)
    g.mat("QP_paint_yellow")["pbrMetallicRoughness"]["baseColorFactor"] = [1,.84,.66,1]
    for mesh in ("terrain_play","terrain_backdrop","curb"):
        reshape_rock(g,g.mesh(mesh))
    rockfall(g,g.mesh("terrain_play"))
    crusher(g)
    g.write(file)


if __name__ == "__main__":
    mall()
    quarry()
