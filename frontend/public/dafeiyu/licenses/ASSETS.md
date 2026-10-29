# 角色素材来源

本目录中的 pet/*.webm 与从 idle.webm 提取的 poster.png 来自 MerZlin/dsh-pet-indesktop，固定提交 34d810b1eadd98d00e7cb9b3b51428a45b5bf03e。

来源：https://github.com/MerZlin/dsh-pet-indesktop
原始角色 / 动作来源：https://github.com/PC2005-cloud/dsh-pet
角色 OC「溟月」作者：上善无形。素材由社区成员整理制作。

上游 THIRD_PARTY_NOTICES.md 第 2 节注明：此类同人素材按 CC BY-NC-SA 类条款发布，仅限个人非商业使用，须保留署名与来源，不得用于商业/盈利场景。上游未指定精确的 CC 版本，本项目不擅自改写为确定版本。

网站用于商业场景时，请替换 public/pet/ 中的资源或另行取得权利人许可。pet/idle.webm 已从上游重新编码以减小体积：宽度由 640 缩为 480（高 270，宽高比不变），VP9，CRF 40，保留透明通道（`yuva420p`），帧数与时长不变。解码须指定 `-c:v libvpx-vp9`，ffmpeg 默认的 vp9 解码器不输出 alpha。命令：`ffmpeg -c:v libvpx-vp9 -i <上游 idle.webm> -vf scale=480:-2 -c:v libvpx-vp9 -pix_fmt yuva420p -crf 40 -b:v 0 -row-mt 1 idle.webm`。pet/ 下其余 WebM 未修改，poster.png 为视频静帧。运行时加载的是同尺寸的 poster.webp（由 poster.png 转换为 WebP，画面不变），poster.png 原文件保留。参考代码的 MIT 声明与完整第三方声明一并保留。
