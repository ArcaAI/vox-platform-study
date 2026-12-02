# Guest side of the move: discard the unallocated space in the guest VG (fstrim only covers mounted filesystems).
set -e; exec 2>&1
vgs --noheadings -o vg_free --units g ubuntu-vg
lvcreate -q -y -l 100%FREE -n e0trim ubuntu-vg >/dev/null
blkdiscard /dev/ubuntu-vg/e0trim
lvremove -q -y ubuntu-vg/e0trim >/dev/null
echo vg-free-discarded
