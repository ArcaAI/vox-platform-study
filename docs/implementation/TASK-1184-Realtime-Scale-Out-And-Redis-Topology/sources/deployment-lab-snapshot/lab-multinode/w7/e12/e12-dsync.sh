# runs inside a container: N single 4 KiB O_DSYNC writes to $1, prints per-op microseconds sorted, then removes the file
F=$1; N=${2:-30}; i=0
while [ $i -lt $N ]; do a=$(date +%s%N); dd if=/dev/zero of=$F bs=4096 count=1 oflag=dsync conv=notrunc 2>/dev/null; b=$(date +%s%N); echo $(( (b-a)/1000 )); i=$((i+1)); done | sort -n | tr '\n' ' '; rm -f $F; echo
