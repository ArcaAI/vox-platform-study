#!/bin/zsh
for K in d1-2b@q8_0 d1-omni-2b d1-3b@q4_k_m d1-3b@q8_0; do ./drive20.sh $K 65536 > logs/$K.log 2>&1; tail -1 logs/$K.log; done
echo "[D1 DONE]"
