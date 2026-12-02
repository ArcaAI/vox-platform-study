# Guest prep for a fresh clone of template 902 (runs inside the guest via gx.sh, link still down).
# Prepend: HN=<hostname> IP=<last octet on 10.10.1.0/24> DATA=<yes|no>
# Resets identity (hostname, machine-id, SSH host keys), replaces the template netplan, disables swap,
# sets up open-iscsi + the multipath sd* blacklist for Longhorn, and formats/mounts the data disk at /data.
# expects HN (hostname) IP (last octet) DATA (yes/no) prepended
set -e
exec 2>&1
hostnamectl set-hostname "$HN"
sed -i "/127.0.1.1/d" /etc/hosts; echo "127.0.1.1 $HN" >> /etc/hosts
rm -f /etc/machine-id /var/lib/dbus/machine-id; systemd-machine-id-setup >/dev/null; ln -sf /etc/machine-id /var/lib/dbus/machine-id
rm -f /etc/ssh/ssh_host_*; ssh-keygen -A >/dev/null
mkdir -p /root/template-netplan-backup; mv /etc/netplan/*.yaml /root/template-netplan-backup/ 2>/dev/null || true
echo 'network: {config: disabled}' > /etc/cloud/cloud.cfg.d/99-disable-network-config.cfg
cat > /etc/netplan/01-lab.yaml <<NP
network:
  version: 2
  ethernets:
    enp6s18:
      addresses: [10.10.1.$IP/24]
      routes:
        - to: default
          via: 10.10.1.1
      nameservers:
        addresses: [8.8.8.8, 1.1.1.1]
NP
chmod 600 /etc/netplan/01-lab.yaml; netplan generate
swapoff -a; sed -i '/swap/s/^[^#]/#&/' /etc/fstab; rm -f /swap.img
cat > /etc/multipath.conf <<MP
defaults {
    user_friendly_names yes
}
# Longhorn: keep multipathd off the iSCSI block devices it creates
blacklist {
    devnode "^sd[a-z0-9]+"
}
MP
systemctl restart multipathd || true
echo iscsi_tcp > /etc/modules-load.d/longhorn.conf; modprobe iscsi_tcp; systemctl enable --now iscsid >/dev/null 2>&1
cat > /etc/sysctl.d/90-lab-k8s.conf <<SC
fs.inotify.max_user_instances = 8192
fs.inotify.max_user_watches = 524288
vm.swappiness = 0
SC
sysctl --system >/dev/null
if [ "$DATA" = yes ] && ! blkid /dev/vdb >/dev/null 2>&1; then mkfs.ext4 -q -L lab-data /dev/vdb; fi
if [ "$DATA" = yes ]; then mkdir -p /data; grep -q lab-data /etc/fstab || echo 'LABEL=lab-data /data ext4 defaults,discard,nofail 0 2' >> /etc/fstab; mount -a; fi
mkdir -p /data/local-path /data/longhorn
fstrim -av || true
echo "PREP-OK $HN 10.10.1.$IP"; hostname; df -h / /data | tail -n +2
