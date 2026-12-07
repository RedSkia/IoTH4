# IndoorPos på Sense HAT. Kør i pi/:
#   sudo make          → alt (broker, install, stop, start)
#   sudo make stop     → stop servicen (fx før man starter indoorpos-sensehat i hånden)
#   sudo make start    → start den igen
APP = indoorpos-sensehat

all: broker install stop start

broker:
	apt-get install -y mosquitto mosquitto-clients

install:
	ln -sf $(CURDIR)/sensehat.py /usr/local/bin/$(APP)
	install -D -m 644 $(APP).1 /usr/local/share/man/man1/$(APP).1
	mandb -q
	install -m 644 $(APP).service /etc/systemd/system/$(APP).service
	systemctl daemon-reload
	systemctl enable $(APP)

stop:
	systemctl stop $(APP)

start:
	systemctl start $(APP)

.PHONY: all broker install stop start
