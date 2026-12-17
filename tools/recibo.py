"""Lectura local asistida. No guarda ni transmite el recibo. Requiere Poppler y Tesseract."""
import argparse
from pathlib import Path
import re
import subprocess
import sys

def ejecutar(args, data=None):
    return subprocess.run(args,input=data,timeout=40,capture_output=True,check=True).stdout

def leer(path):
    path=path.resolve(strict=True)
    if not path.is_file() or path.stat().st_size>12*1024*1024:
        raise ValueError("Elegí un archivo de hasta 12 MB")
    if path.suffix.lower()=='.pdf':
        raw=ejecutar(['pdftotext','-f','1','-l','1','-layout',str(path),'-']).decode('utf8','replace')
        if list(detectar(raw)):
            return raw
        image=ejecutar(['pdftoppm','-singlefile','-scale-to','2200','-gray',str(path)])
    elif path.suffix.lower() in ('.jpg','.jpeg','.png'):
        image=path.read_bytes()
    else:
        raise ValueError("Formato admitido: PDF, JPG o PNG")
    langs=ejecutar(['tesseract','--list-langs']).splitlines()
    lang='spa' if b'spa' in langs else 'eng'
    return ejecutar(['tesseract','stdin','stdout','-l',lang,'--psm','6'],image).decode('utf8','replace')

def detectar(text):
    for line in text.splitlines():
        match=re.search(r'(?i)\b(sac sobre vacaciones|sac sobre preaviso|sac sobre integraci[oó]n|vacaciones|preaviso|integraci[oó]n|antig[uü]edad|d[ií]as trabajados|aguinaldo|sac|total descuentos|total deducciones)\b',line)
        amounts=re.findall(r'(?<![\d.,-])(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?!\d)',line)
        if match and len(amounts)==1:
            yield match[1]+' '+amounts[0]

if __name__=='__main__':
    p=argparse.ArgumentParser(description='Extrae sugerencias de la primera página. Revisá los valores antes de pegarlos.')
    p.add_argument('recibo',type=Path)
    try:
        rows=list(detectar(leer(p.parse_args().recibo)))
        if not rows:
            sys.exit('Sin coincidencias claras. Completá a mano.')
        print(*rows,sep='\n')
        print('Solo primera página. Revisá todos los importes y completá los faltantes.',file=sys.stderr)
    except (OSError,ValueError,subprocess.SubprocessError) as error:
        sys.exit('No se pudo leer. Revisá el archivo y la instalación de Poppler y Tesseract. '+type(error).__name__)
