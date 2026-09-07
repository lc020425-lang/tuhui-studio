#!/usr/bin/env bash
# Unified deployment; no package installation, daemon restart, reset or secret output.
SCRIPT_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
BOOTSTRAP_IMAGE='public.ecr.aws/docker/library/node@sha256:d649c27dae7ba0137b3cef5dd75baa422c08dc3d9e3fc0c23dfb172dc3cc6436'
die() { printf '部署未完成：%s\n' "$1" >&2; return 1; }
usage() {
  cat <<'HELP'
Usage: bash deploy.sh <doctor|install|status|check|update|logs|rollback> [options]
  --dir PATH                 独立目录，默认 /opt/ai-drawing-platform/app
  --port NUMBER              install专用，本机端口3001，范围1024–65535
  --url ORIGIN               install专用，已有HTTP(S)站点来源，可不填
  --repo OWNER/REPO          install专用，默认 lc020425-lang/ai-drawing-platform
  --manifest FILE.json       install专用，已核实的本地发布清单
  --github-token-file FILE   install专用，私有仓库只读令牌文件，权限600
  --registry-config DIR      install/doctor专用，专用Docker认证目录
  --yes                     install/update/rollback跳过交互确认
  --help                    显示说明，不调用Docker

需要Linux/amd64、现有rootful本机Docker和Compose，不安装宿主机Node/npm。
logs显示筛选后的更新阶段日志。没有正式Release时install安全停止。
HELP
}
parse_args() {
  COMMAND="${1:---help}"; [[ $# -eq 0 ]] || shift
  case "$COMMAND" in --help|-h|help) COMMAND=help ;; doctor|install|status|check|update|logs|rollback) ;; *) die '未知命令'; return 1 ;; esac
  INSTALL_DIR='/opt/ai-drawing-platform/app'
  if [[ -f "$SCRIPT_ROOT/install.env" && -f "$SCRIPT_ROOT/control/current.json" ]]; then INSTALL_DIR="$SCRIPT_ROOT"; fi
  PORT=3001; PUBLIC_URL=''; REPO='lc020425-lang/ai-drawing-platform'; MANIFEST=''; TOKEN_FILE=''; YES=false
  REGISTRY_CONFIG="${HOME:-/root}/.config/ai-drawing-platform/registry"
  local seen='|' option
  while [[ $# -gt 0 ]]; do
    option="$1"; shift
    [[ "$seen" != *"|$option|"* ]] || { die '选项重复'; return 1; }; seen+="$option|"
    case "$option" in
      --yes) YES=true ;;
      --dir|--port|--url|--repo|--manifest|--github-token-file|--registry-config)
        [[ $# -gt 0 && "$1" != --* && -n "$1" ]] || { die '选项缺少值'; return 1; }
        case "$option" in
          --dir) INSTALL_DIR="$1" ;; --port) PORT="$1" ;; --url) PUBLIC_URL="$1" ;; --repo) REPO="$1" ;;
          --manifest) MANIFEST="$1" ;; --github-token-file) TOKEN_FILE="$1" ;; --registry-config) REGISTRY_CONFIG="$1" ;;
        esac; shift ;;
      *) die '未知选项，凭证只接受文件路径'; return 1 ;;
    esac
  done
  if [[ "$COMMAND" != install ]]; then
    [[ "$seen" != *'|--port|'* && "$seen" != *'|--url|'* && "$seen" != *'|--repo|'* && "$seen" != *'|--manifest|'* && "$seen" != *'|--github-token-file|'* ]] || { die '这些选项只用于首次安装'; return 1; }
    [[ "$COMMAND" == doctor || "$seen" != *'|--registry-config|'* ]] || { die '已安装命令使用本项目凭证目录'; return 1; }
  fi
  [[ "$YES" == false || "$COMMAND" == install || "$COMMAND" == update || "$COMMAND" == rollback ]] || { die '此命令不接受--yes'; return 1; }
  [[ "$INSTALL_DIR" =~ ^/([a-zA-Z0-9_-][a-zA-Z0-9._-]*/)+[a-zA-Z0-9_-][a-zA-Z0-9._-]*$ && "$INSTALL_DIR" != *'/../'* && "$INSTALL_DIR" != *'/./'* ]] || { die '需要规范的绝对Linux安装路径'; return 1; }
  case "$INSTALL_DIR" in /opt/hermes|/opt/hermes/*|/opt/sub2api|/opt/sub2api/*) die '拒绝使用已知其他项目目录'; return 1 ;; esac
  [[ "$PORT" =~ ^[0-9]{1,5}$ ]] && (( 10#$PORT >= 1024 && 10#$PORT <= 65535 )) || { die '端口必须在1024到65535之间'; return 1; }
  [[ "$REPO" =~ ^[a-z0-9][a-z0-9-]*/[a-z0-9][a-z0-9._-]*$ ]] || { die '仓库标识无效'; return 1; }
  [[ "$SCRIPT_ROOT" != *','* && "$REGISTRY_CONFIG" != *','* && "$TOKEN_FILE" != *','* && "$MANIFEST" != *','* ]] || { die 'Docker挂载路径不能含逗号'; return 1; }
}
docker_cmd() { env -u DOCKER_CONTEXT DOCKER_HOST=unix:///var/run/docker.sock docker --config "$REGISTRY_CONFIG" "$@"; }
no_link_path() {
  local p="$1" part prefix='' rest
  [[ "$p" == /* && "$p" != *'/../'* && "$p" != *'/./'* && "$p" != *'//'* && "$p" != *$'\n'* && "$p" != *$'\r'* ]] || { die '凭证需要规范的绝对路径'; return 1; }
  rest="${p#/}"
  while [[ -n "$rest" ]]; do
    part="${rest%%/*}"; prefix+="/$part"
    [[ ! -L "$prefix" ]] || { die '凭证路径不能包含符号链接'; return 1; }
    [[ "$rest" == */* ]] || break
    rest="${rest#*/}"
  done
}
private_input() {
  local file="$1" limit="$2" size links mode
  no_link_path "$file"
  [[ -f "$file" && ! -L "$file" ]] || { die '凭证必须是普通文件'; return 1; }
  size="$(stat -c '%s' -- "$file")"; links="$(stat -c '%h' -- "$file")"; mode="$(stat -c '%a' -- "$file")"
  [[ "$size" =~ ^[0-9]+$ && "$links" == 1 && "$mode" =~ ^[0-7]{3,4}$ ]] && (( size <= limit && (8#$mode & 077) == 0 )) || { die '凭证必须为有界、无硬链接且仅所有者可读的文件'; return 1; }
}
validate_inputs() {
  local p
  REGISTRY_INPUT_DIR="$REGISTRY_CONFIG"
  if [[ "$COMMAND" == install || "$COMMAND" == doctor ]]; then
    no_link_path "$REGISTRY_INPUT_DIR"
    [[ "$REGISTRY_INPUT_DIR" != */.docker && "$REGISTRY_INPUT_DIR" != */.docker/* ]] || { die '请使用专用认证目录，不读取全局Docker凭证'; return 1; }
    if [[ -e "$REGISTRY_INPUT_DIR/config.json" || -L "$REGISTRY_INPUT_DIR/config.json" ]]; then private_input "$REGISTRY_INPUT_DIR/config.json" 65536; fi
  fi
  if [[ -n "$TOKEN_FILE" ]]; then
    case "$TOKEN_FILE" in */.ssh|*/.ssh/*|*/.env*) die '不读取环境文件或SSH私钥作为发布凭证'; return 1 ;; esac
    case "${TOKEN_FILE,,}" in *.pem|*.key|*.pfx|*.p12) die '不读取私钥格式文件作为发布凭证'; return 1 ;; esac
    private_input "$TOKEN_FILE" 4096
  fi
}
stage_inputs() {
  local work="$1"
  mkdir -m 700 -- "$work/registry" "$work/auth"
  if [[ -n "$TOKEN_FILE" ]]; then
    private_input "$TOKEN_FILE" 4096
    cp -- "$TOKEN_FILE" "$work/auth/github-token"; chmod 600 "$work/auth/github-token"
    TOKEN_FILE="$work/auth/github-token"
  fi
  if [[ -f "$REGISTRY_INPUT_DIR/config.json" ]]; then
    private_input "$REGISTRY_INPUT_DIR/config.json" 65536
    cp -- "$REGISTRY_INPUT_DIR/config.json" "$work/registry/config.json"
  else printf '{}\n' > "$work/registry/config.json"; fi
  chmod 600 "$work/registry/config.json"
  REGISTRY_CONFIG="$work/registry"
}
require_host() {
  [[ "$(uname -s)" == Linux ]] || { die '请在目标Linux宿主机执行，Windows继续使用开发命令'; return 1; }
  [[ "$(id -u)" == 0 ]] || { die '安装和管理需要本机root权限'; return 1; }
  [[ -z "${DOCKER_HOST:-}" || "$DOCKER_HOST" == unix:///var/run/docker.sock ]] || { die '拒绝远程或不明确的Docker连接'; return 1; }
  [[ -z "${DOCKER_CONTEXT:-}" || "$DOCKER_CONTEXT" == default ]] || { die '请确认本机默认Docker上下文'; return 1; }
  command -v stat >/dev/null || { die '需要基本的文件权限检查工具stat'; return 1; }
  validate_inputs
  REGISTRY_CONFIG="$(mktemp -d /tmp/aip-docker-client.XXXXXXXX)"; chmod 700 "$REGISTRY_CONFIG"
  printf '{}\n' > "$REGISTRY_CONFIG/config.json"; chmod 600 "$REGISTRY_CONFIG/config.json"
  command -v docker >/dev/null || { die '未发现Docker，不会自动安装软件'; return 1; }
  [[ -S /var/run/docker.sock ]] || { die '本机Docker接口不可用，当前可能只是Hermes容器或沙箱'; return 1; }
  local server
  server="$(docker_cmd version --format '{{.Server.Os}}/{{.Server.Arch}}' 2>/dev/null)" || { die '无法访问Docker守护进程，没有尝试重启服务'; return 1; }
  [[ "$server" == linux/amd64 ]] || { die '当前发行目标仅支持Linux/amd64'; return 1; }
  docker_cmd compose version >/dev/null 2>&1 || { die '缺少Docker Compose插件，需要另行确认安装'; return 1; }
}
node_prepare() {
  local network="$1"; shift
  docker_cmd run --rm --read-only --cap-drop ALL --user 0:0 --network "$network" --tmpfs /tmp:rw,nosuid,nodev,size=32m \
    --mount "type=bind,src=$SCRIPT_ROOT/deploy,dst=/code,readonly" "${HELPER_MOUNTS[@]}" \
    --entrypoint node "$BOOTSTRAP_IMAGE" /code/commands/prepare.cjs "$@"
}
confirm() {
  local text="$1" reply
  printf '%s\n' "$text"
  [[ "$YES" == true ]] && return 0
  [[ -t 0 ]] || { die '非交互变更需要明确传入--yes，未执行变更'; return 1; }
  read -r -p '输入 yes 确认，其他输入取消：' reply
  [[ "$reply" == yes ]] || { die '已取消，没有执行变更'; return 1; }
}
copy_bundle() {
  local out="$1" file
  local files=(deploy.sh deploy/setup.cjs deploy/compose.release.yaml deploy/commands/prepare.cjs deploy/commands/initialize.cjs deploy/updater/cli.cjs deploy/updater/contract.cjs deploy/updater/docker.cjs deploy/updater/effects.cjs deploy/updater/engine.cjs deploy/updater/http.cjs deploy/updater/main.cjs deploy/updater/releases.cjs deploy/updater/store.cjs)
  for file in "${files[@]}"; do
    [[ -f "$SCRIPT_ROOT/$file" && ! -L "$SCRIPT_ROOT/$file" ]] || { die '部署包缺少受支持的代码文件'; return 1; }
    mkdir -p -m 700 -- "$out/$(dirname -- "$file")"
    cp -- "$SCRIPT_ROOT/$file" "$out/$file"
  done
}
load_profile() {
  [[ -d "$INSTALL_DIR" && ! -L "$INSTALL_DIR" ]] || { die '尚未找到本项目安装目录'; return 1; }
  local profile_file
  profile_file="$(mktemp)"; chmod 600 "$profile_file"
  HELPER_MOUNTS=(--mount "type=bind,src=$INSTALL_DIR,dst=/installation,readonly")
  node_prepare none profile --dir "$INSTALL_DIR" --read-dir /installation > "$profile_file" || { die '安装配置校验失败，未调用Compose变更'; return 1; }
  mapfile -t PROFILE < "$profile_file"
  [[ ${#PROFILE[@]} -eq 8 ]] || { die '安装配置结构无效'; return 1; }
  REGISTRY_CONFIG="$INSTALL_DIR/secrets/registry"
  private_input "$REGISTRY_CONFIG/config.json" 65536
}
compose_cmd() (
  export INSTALL_DIR="${PROFILE[0]}" COMPOSE_PROJECT_NAME="${PROFILE[1]}" APP_IMAGE="${PROFILE[2]}" UPDATER_IMAGE="${PROFILE[3]}"
  export IMAGE_REPOSITORY="${PROFILE[4]}" GITHUB_REPOSITORY="${PROFILE[5]}" APP_PORT="${PROFILE[6]}" PUBLIC_APP_URL="${PROFILE[7]}"
  docker_cmd compose --project-name "${PROFILE[1]}" --project-directory "${PROFILE[0]}" --env-file "${PROFILE[0]}/install.env" \
    -f "${PROFILE[0]}/compose.yaml" -f "${PROFILE[0]}/control/image.override.json" "$@"
)
updater_cli() { compose_cmd exec -T updater node /updater/cli.cjs "$@"; }
install_app() {
  [[ ! -e "$INSTALL_DIR" && ! -L "$INSTALL_DIR" ]] || { die '安装目录已存在，不覆盖数据或重新生成秘密，请用status检查'; return 1; }
  local parent work proof app_image updater_image version file
  parent="$(dirname -- "$INSTALL_DIR")"
  case "$parent" in /|/opt|/srv|/var|/home|/usr|/tmp) die '需要专用父目录，例如 /opt/ai-drawing-platform/app'; return 1 ;; esac
  HELPER_MOUNTS=()
  local options=(options --dir "$INSTALL_DIR" --repo "$REPO" --port "$PORT")
  [[ -z "$PUBLIC_URL" ]] || options+=(--url "$PUBLIC_URL")
  node_prepare none "${options[@]}"
  if command -v ss >/dev/null; then
    if ss -H -ltn | awk '{print $4}' | grep -Eq "[:.]$((10#$PORT))$"; then die '端口已占用，不会停止占用者'; return 1; fi
  else printf '提示：未发现ss，端口可用性将由Docker实际绑定校验。\n'; fi
  umask 077; mkdir -p -m 700 -- "$parent"
  [[ "$(cd -- "$parent" && pwd -P)" == "$parent" ]] || { die '安装父目录不能经符号链接转向'; return 1; }
  work="$(mktemp -d "$parent/.aip-bootstrap.XXXXXXXX")"; proof="$RANDOM-$RANDOM-$$"
  printf '%s' "$proof" > "$work/mount-proof"
  HELPER_MOUNTS=(--mount "type=bind,src=$work,dst=/work,readonly")
  node_prepare none challenge --work /work --proof "$proof" || { die 'Docker宿主机看不到同一路径，不在未映射的Hermes容器部署；临时目录已保留'; return 1; }
  stage_inputs "$work"
  copy_bundle "$work/bundle"
  if [[ -z "$MANIFEST" && -f "$SCRIPT_ROOT/release-manifest.json" ]]; then MANIFEST="$SCRIPT_ROOT/release-manifest.json"; fi
  HELPER_MOUNTS=(--mount "type=bind,src=$work,dst=/work")
  local manifest_args=(manifest --repo "$REPO" --work /work) network=bridge
  if [[ -n "$MANIFEST" ]]; then
    [[ "$MANIFEST" == *.json && -f "$MANIFEST" && ! -L "$MANIFEST" ]] || { die '清单必须是已核实的普通JSON文件'; return 1; }
    cp -- "$MANIFEST" "$work/input-manifest.json"; manifest_args+=(--manifest /work/input-manifest.json); network=none
  fi
  if [[ -n "$TOKEN_FILE" ]]; then
    [[ -f "$TOKEN_FILE" && ! -L "$TOKEN_FILE" ]] || { die '发布凭证文件不可用'; return 1; }
    TOKEN_FILE="$(cd -- "$(dirname -- "$TOKEN_FILE")" && pwd -P)/$(basename -- "$TOKEN_FILE")"
    HELPER_MOUNTS+=(--mount "type=bind,src=$TOKEN_FILE,dst=/credentials/github-token,readonly")
    manifest_args+=(--github-token-file /credentials/github-token)
  fi
  node_prepare "$network" "${manifest_args[@]}"
  app_image="$(cat -- "$work/app-image")"; updater_image="$(cat -- "$work/updater-image")"; version="$(cat -- "$work/version")"
  [[ "$app_image" == "ghcr.io/$REPO@sha256:"* && "$updater_image" == "ghcr.io/$REPO-updater@sha256:"* && "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { die '引导结果无效'; return 1; }
  confirm "将安装版本 $version 到 $INSTALL_DIR，仅绑定127.0.0.1:$PORT，不覆盖已有数据。"
  docker_cmd pull "$app_image"; docker_cmd pull "$updater_image"
  docker_cmd run --rm --network none --read-only --cap-drop ALL --tmpfs /data:rw,nosuid,nodev,size=16m,uid=1000,gid=1000 \
    --entrypoint node "$app_image" -e "process.stdout.write(require('fs').readFileSync('/app/release.json','utf8'))" > "$work/app-build.json"
  HELPER_MOUNTS=(--mount "type=bind,src=$work,dst=/work,readonly")
  node_prepare none verify --repo "$REPO" --manifest /work/release-manifest.json --build /work/app-build.json
  docker_cmd run --rm --network none --read-only --cap-drop ALL --entrypoint node "$updater_image" /updater/cli.cjs --help >/dev/null
  local mounts=(--mount "type=bind,src=$parent,dst=$parent" --mount "type=bind,src=$work/bundle,dst=/bundle,readonly" --mount "type=bind,src=$work/release-manifest.json,dst=/release-manifest.json,readonly")
  local init=(--dir "$INSTALL_DIR" --repo "$REPO" --port "$PORT" --manifest /release-manifest.json --bundle /bundle)
  [[ -z "$PUBLIC_URL" ]] || init+=(--url "$PUBLIC_URL")
  if [[ -n "$TOKEN_FILE" ]]; then mounts+=(--mount "type=bind,src=$TOKEN_FILE,dst=/credentials/github-token,readonly"); init+=(--github-token-file /credentials/github-token); fi
  if [[ -f "$REGISTRY_CONFIG/config.json" ]]; then
    file="$(cd -- "$REGISTRY_CONFIG" && pwd -P)/config.json"; mounts+=(--mount "type=bind,src=$file,dst=/credentials/registry.json,readonly"); init+=(--registry-config-file /credentials/registry.json)
  fi
  docker_cmd run --rm --network none --read-only --cap-drop ALL --cap-add CHOWN --user 0:0 --tmpfs /tmp:rw,nosuid,nodev,size=32m \
    "${mounts[@]}" --entrypoint node "$updater_image" /installer/commands/initialize.cjs "${init[@]}"
  load_profile
  compose_cmd up -d --no-deps --pull never --wait --wait-timeout 180 app updater
  updater_cli status
  printf '安装完成。入口：%s\n初始管理员信息仅在 %s/secrets/app.env，请私下查看，不贴到聊天或日志。\n' "${PUBLIC_URL:-http://127.0.0.1:$PORT}" "$INSTALL_DIR"
  printf '后续：bash %s/deploy.sh update\n引导记录保留：%s\n' "$INSTALL_DIR" "$work"
}
main() (
  set -euo pipefail; set +x
  parse_args "$@"
  [[ "$COMMAND" != help ]] || { usage; return 0; }
  require_host
  [[ "$COMMAND" != doctor ]] || { printf '本机Linux/amd64 Docker与Compose可用；未安装软件、未修改服务或数据。\n'; return 0; }
  if [[ "$COMMAND" == install ]]; then install_app; return; fi
  load_profile
  case "$COMMAND" in
    status) updater_cli status ;; check) updater_cli check ;; logs) updater_cli logs ;;
    update|rollback)
      local target code=0
      if [[ "$COMMAND" == update ]]; then target="$(updater_cli check --target)" || code=$?; else target="$(updater_cli target rollback)" || code=$?; fi
      if [[ "$COMMAND" == update && "$code" == 3 ]]; then printf '没有可升级的新稳定版本。\n'; return 0; fi
      [[ "$code" == 0 && "$target" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { die '未取得准确版本，没有发送变更请求'; return 1; }
      confirm "确认${COMMAND}到版本 $target：将有短暂维护，保留数据库与图片；回滚不会恢复旧数据库。"
      updater_cli "$COMMAND" --version "$target" --yes ;;
  esac
)
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
