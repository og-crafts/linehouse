binmode STDOUT; $|=1; my $d=shift; my $n=shift||1e9; my $b=shift||1;
for(my $i=1;$i<=$n;$i++){ printf "N%07d \xc3\xa9\xe6\xbc\xa2\xf0\x9f\x99\x82 \e[32mok\e[0m\r\n",$i; select(undef,undef,undef,$d) if $d>0 && $i%$b==0 } sleep 9999;
