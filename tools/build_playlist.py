#!/usr/bin/env python3
"""public/music/*.mp3 の ID3 タグから曲名・アーティスト・カバー画像を取り出し、
public/covers/ と public/playlist.json を作り直す。既存の playlist.json の曲順は維持し、新しい曲は末尾に追加する。

使い方（プロジェクトのフォルダで）:  python3 tools/build_playlist.py
"""
import json
import os
import struct
import unicodedata

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'public')
MUSIC = os.path.join(ROOT, 'music')
COVERS = os.path.join(ROOT, 'covers')
PLAYLIST = os.path.join(ROOT, 'playlist.json')
EXT = {'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png', 'image/webp': '.webp'}


def synchsafe(b):
    return (b[0] << 21) | (b[1] << 14) | (b[2] << 7) | b[3]


def decode_text(body):
    enc, data = body[0], body[1:]
    codec = {0: 'latin-1', 1: 'utf-16', 2: 'utf-16-be', 3: 'utf-8'}.get(enc, 'latin-1')
    text = data.decode(codec, errors='replace')
    return unicodedata.normalize('NFC', text.split('\x00')[0].strip())


def read_tags(path):
    with open(path, 'rb') as f:
        head = f.read(10)
        if head[:3] != b'ID3':
            return {}
        ver, size = head[3], synchsafe(head[6:10])
        data = f.read(size)
    tags, p = {}, 0
    while p + 10 <= len(data):
        fid = data[p:p + 4]
        if fid[0] == 0:
            break
        fs = synchsafe(data[p + 4:p + 8]) if ver == 4 else struct.unpack('>I', data[p + 4:p + 8])[0]
        body = data[p + 10:p + 10 + fs]
        p += 10 + fs
        if fid in (b'TIT2', b'TPE1', b'TALB'):
            tags[fid.decode()] = decode_text(body)
        elif fid == b'APIC' and 'APIC' not in tags:
            enc = body[0]
            mime_end = body.index(b'\x00', 1)
            mime = body[1:mime_end].decode('latin-1').lower()
            q = mime_end + 2  # picture type の次から説明文
            if enc in (1, 2):  # UTF-16 の説明文は \x00\x00 終端
                while body[q:q + 2] != b'\x00\x00':
                    q += 2
                q += 2
            else:
                q = body.index(b'\x00', q) + 1
            tags['APIC'] = (mime, body[q:])
    return tags


def main():
    old = {}
    meta = {'title': 'プレイリスト', 'tracks': []}
    if os.path.exists(PLAYLIST):
        meta = json.load(open(PLAYLIST, encoding='utf-8'))
        old = {t['file']: t for t in meta.get('tracks', [])}

    files = sorted('music/' + f for f in os.listdir(MUSIC) if f.lower().endswith('.mp3') and not f.startswith('._'))
    order = [f for f in old if f in files] + [f for f in files if f not in old]

    os.makedirs(COVERS, exist_ok=True)
    tracks = []
    for f in order:
        tags = read_tags(os.path.join(ROOT, f))
        base = os.path.splitext(os.path.basename(f))[0]
        prev = old.get(f, {})
        t = {
            'file': f,
            'title': tags.get('TIT2') or prev.get('title') or base,
            'artist': tags.get('TPE1') or prev.get('artist') or '',
        }
        if 'APIC' in tags:
            mime, img = tags['APIC']
            name = 'covers/' + base + EXT.get(mime, '.jpg')
            with open(os.path.join(ROOT, name), 'wb') as out:
                out.write(img)
            t['cover'] = name
        tracks.append(t)

    meta['tracks'] = tracks
    with open(PLAYLIST, 'w', encoding='utf-8') as out:
        json.dump(meta, out, ensure_ascii=False, indent=2)
        out.write('\n')
    print(f'{len(tracks)} tracks, {sum("cover" in t for t in tracks)} covers')


if __name__ == '__main__':
    main()
