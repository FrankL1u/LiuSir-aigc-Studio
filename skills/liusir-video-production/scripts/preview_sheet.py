"""把按剪辑顺序列出的单镜静帧与镜号、时间码排成一张预演图。"""
import argparse
import json
import math
import os
import shutil
import subprocess
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps


def label_font(path, labels):
    if path:
        return ImageFont.truetype(str(Path(path).expanduser()), 20)
    fc_list = shutil.which("fc-list")
    if fc_list:
        chars = sorted({ord(char) for label in labels for char in label if not char.isspace()})
        charset = " ".join(format(char, "x") for char in chars)
        result = subprocess.run(
            [fc_list, "-f", "%{file}\t%{index}\n", ":lang=zh:charset=" + charset],
            capture_output=True, text=True, check=False,
        )
        if result.returncode == 0:
            for row in result.stdout.splitlines():
                filename, _, index = row.rpartition("\t")
                if filename and index.isdigit():
                    try:
                        return ImageFont.truetype(filename, 20, index=int(index))
                    except OSError:
                        continue
    raise ValueError("请通过 --font 或 LIUSIR_PREVIEW_FONT 指定支持标签文字的字体文件")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path, help="JSON 数组，每项含 image、label；图片路径相对于 JSON")
    parser.add_argument("output", type=Path)
    parser.add_argument("--aspect", required=True, help="项目画幅，如 16:9")
    parser.add_argument("--columns", type=int, default=3)
    parser.add_argument("--font", default=os.environ.get("LIUSIR_PREVIEW_FONT"), help="字体文件，省略时从系统字体库匹配")
    args = parser.parse_args()
    try:
        width, height = map(int, args.aspect.split(":"))
        if min(width, height, args.columns) < 1:
            raise ValueError("画幅和列数必须为正整数")
        items = json.loads(args.manifest.read_text(encoding="utf-8"))
        if not isinstance(items, list) or not items:
            raise ValueError("预演图至少需要一镜")
        columns = min(len(items), args.columns)
        tile_width = 480
        tile_height = max(1, round(tile_width * height / width))
        gutter, label_height = 16, 38
        rows = math.ceil(len(items) / columns)
        sheet = Image.new("RGB", (gutter + columns * (tile_width + gutter),
                                  gutter + rows * (tile_height + label_height + gutter)), "#182020")
        draw = ImageDraw.Draw(sheet)
        font = label_font(args.font, [item["label"] for item in items])
        for index, item in enumerate(items):
            x = gutter + index % columns * (tile_width + gutter)
            y = gutter + index // columns * (tile_height + label_height + gutter)
            label = item["label"]
            if draw.textlength(label, font=font) > tile_width:
                raise ValueError(f"第 {index + 1} 镜标签过长，请保留镜号与时间码")
            with Image.open(args.manifest.parent / item["image"]) as frame:
                picture = ImageOps.pad(ImageOps.exif_transpose(frame).convert("RGB"),
                                       (tile_width, tile_height), color="black")
                sheet.paste(picture, (x, y))
            draw.text((x, y + tile_height + 6), label, font=font, fill="white")
        with args.output.open("xb") as output:
            sheet.save(output, format="PNG")
    except (OSError, ValueError, TypeError, KeyError) as error:
        parser.exit(1, f"无法制作预演图：{error}\n")


if __name__ == "__main__":
    main()
