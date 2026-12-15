# 第三方组件

图片处理插件 `vendor/` 里的文件来自以下项目（由 `marketplace/tools/image/build.mjs` 生成）。

| 组件 | 用途 | 许可证 |
| --- | --- | --- |
| [ImageMagick](https://imagemagick.org) / [magick-wasm](https://github.com/dlemstra/magick-wasm) | HEIC、JPEG 2000、JPEG XL、TIFF、PSD、RAW、EXR、DDS、FITS、DICOM 等格式的读写 | Apache-2.0（ImageMagick License），内含 libheif（LGPL-3.0）、LibRaw（LGPL-2.1 / CDDL-1.0）等库 |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) | 运行本地 AI 模型 | MIT |
| [Tesseract.js](https://github.com/naptha/tesseract.js) / tesseract.js-core | 文字识别（OCR） | Apache-2.0 |
| [tessdata_best（int）](https://github.com/tesseract-ocr/tessdata_best) eng、chi_sim | OCR 识别数据 | Apache-2.0 |
| [zxing-wasm](https://github.com/Sec-ant/zxing-wasm)（zxing-cpp） | 二维码 / 条形码识别和生成 | MIT / Apache-2.0 |
| [ag-psd](https://github.com/Agamnentzar/ag-psd) | PSD 图层读写 | MIT |
| [exifr](https://github.com/MikeKovarik/exifr) | EXIF / IPTC / XMP / GPS 读取 | MIT |
| [piexifjs](https://github.com/hMatoba/piexifjs) | JPEG EXIF 写入 | MIT |
| [gifenc](https://github.com/mattdesl/gifenc) | GIF 编码、调色板量化 | MIT |
| [UPNG.js](https://github.com/photopea/UPNG.js) / pako | APNG 编码、PNG 有损压缩 | MIT |
| [MozJPEG](https://github.com/mozilla/mozjpeg) / [OxiPNG](https://github.com/shssoichiro/oxipng)（jSquash） | JPEG 编码、PNG 无损压缩 | BSD-3-Clause / MIT（jSquash：Apache-2.0） |
| [SVGO](https://github.com/svg/svgo) | SVG 优化 | MIT |
| [imagetracerjs](https://github.com/jankovicsandras/imagetracerjs) | 位图转 SVG | Unlicense |
| [blurhash](https://github.com/woltapp/blurhash) | BlurHash 占位图 | MIT |
| [U²-Net（u2netp）](https://github.com/xuebinqin/U-2-Net) | 快速抠图模型（`models/u2netp.onnx`） | Apache-2.0 |
| [Ultra-Light-Fast-Generic-Face-Detector](https://github.com/Linzaer/Ultra-Light-Fast-Generic-Face-Detector-1MB) | 人脸检测模型（`models/ultraface-320.onnx`） | MIT |
| [Swin2SR](https://github.com/mv-lab/swin2sr)（Xenova ONNX 版） | 2 倍超分辨率模型（`models/swin2sr-x2.onnx`） | Apache-2.0 |

首次使用时下载、缓存在本机的模型：

| 模型 | 用途 | 许可证 |
| --- | --- | --- |
| [ormbg](https://huggingface.co/schirrmacher/ormbg)（onnx-community 量化版） | 高质量抠图 | Apache-2.0 |
| [Swin2SR real-world x4](https://huggingface.co/Xenova/swin2SR-realworld-sr-x4-64-bsrgan-psnr) | 4 倍超分辨率（照片） | Apache-2.0 |
