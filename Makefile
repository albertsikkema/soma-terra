# make run: serve the Chrome editor locally, then open http://localhost:8000 in Chrome or Edge.
# make test: the web tests (Node) and the Python tests (uv).
# make analytics: refresh the copies of the Umami scripts in web/ (after an Umami upgrade).
PORT ?= 8000
UMAMI ?= https://analytics.test001.nl

.PHONY: run test analytics

run:
	@echo "TERRA editor: http://localhost:$(PORT)  (Ctrl+C stops)"
	python3 -m http.server --directory web --bind 127.0.0.1 $(PORT)

test:
	cd web && node --test
	uv run pytest

# Served from the site itself under neutral names, so blockers that match Umami's script URLs let them through.
analytics:
	curl -fsS $(UMAMI)/script.js -o web/visits.js
	curl -fsS $(UMAMI)/recorder.js -o web/replay.js
