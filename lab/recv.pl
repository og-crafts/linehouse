# raw reader: writes everything typed to a file, as hex
system("stty raw -echo"); $|=1; print "READY\r\n"; open(O,">",shift); binmode STDIN; select(O);$|=1;
while(sysread(STDIN,my $b,4096)){ print O unpack("H*",$b) }
