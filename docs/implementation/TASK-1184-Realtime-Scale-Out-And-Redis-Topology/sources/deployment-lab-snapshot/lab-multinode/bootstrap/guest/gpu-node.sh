#!/bin/bash
# TASK-1184 W7 (OD-W7-9a): NVIDIA stack on a lab GPU VM (template 902 clone, Ubuntu 24.04, Secure Boot ON).
# Runs in the guest as root (via gx.sh). What worked on 2026-11-21, after three dead ends (W7-caveats #29, #31):
#   * Secure Boot is on in 902 clones, so DKMS-built modules cannot load. Use Canonical-SIGNED precompiled
#     modules (linux-modules-nvidia-<ver>-server-open-*).
#   * The 590 userspace in the Ubuntu archive is transitional to 595, and signed 595 modules exist only for the
#     current kernel, so: 595.91.07 end to end plus the current linux-generic (6.8.0-151 on 2026-11-21).
#   * nouveau binds the card first: blacklist it and rebuild the initramfs.
#   driver   : blacklist nouveau, install the signed 595 stack and the current kernel, then REBOOT
#   toolkit  : NVIDIA container toolkit 1.20.1 from NVIDIA's apt repo (k3s then adds the nvidia runtime on restart)
#   verify   : nvidia-smi, plus k3s's containerd config lists the nvidia runtimes
set -euo pipefail; exec 2>&1; export DEBIAN_FRONTEND=noninteractive
case "${1:-}" in
  driver)
    printf 'blacklist nouveau\noptions nouveau modeset=0\n' > /etc/modprobe.d/blacklist-nouveau.conf
    apt-get update -qq
    apt-get install -y -q --no-install-recommends linux-generic linux-modules-nvidia-595-server-open-generic \
      nvidia-headless-no-dkms-595-server-open nvidia-utils-595-server >/tmp/gpu-driver.log 2>&1
    update-initramfs -u >/dev/null 2>&1
    echo "installed; reboot into $(ls -1 /boot/vmlinuz-* | sed 's#/boot/vmlinuz-##' | sort -V | tail -n 1)" ;;
  toolkit)
    V=1.20.1-1
    curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | gpg --dearmor --yes -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
    curl -fsSL https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
      | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#' \
      > /etc/apt/sources.list.d/nvidia-container-toolkit.list
    apt-get update -qq
    apt-get install -y -q nvidia-container-toolkit=$V nvidia-container-toolkit-base=$V libnvidia-container-tools=$V libnvidia-container1=$V >/tmp/gpu-toolkit.log 2>&1
    apt-mark hold nvidia-container-toolkit nvidia-container-toolkit-base libnvidia-container-tools libnvidia-container1 >/dev/null
    nvidia-ctk --version | head -1; command -v nvidia-container-runtime ;;
  verify)
    nvidia-smi --query-gpu=name,memory.total,driver_version,pci.bus_id --format=csv,noheader
    grep -c nvidia /var/lib/rancher/k3s/agent/etc/containerd/config.toml 2>/dev/null || echo "k3s not yet restarted" ;;
  *) echo "usage: gpu-node.sh driver|toolkit|verify"; exit 2 ;;
esac
