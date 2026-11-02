.PHONY: api-install api-run api-test web-install web-dev web-build mobile-install mobile-typecheck verify up down

api-install:

	cd backend && python3 -m venv .venv && . .venv/bin/activate && pip install -e '.[dev]'

api-run:

	cd backend && . .venv/bin/activate && uvicorn app.main:app --reload

api-test:

	cd backend && . .venv/bin/activate && pytest

web-install:

	cd apps/web && npm install

web-dev:

	cd apps/web && npm run dev

web-build:

	cd apps/web && npm run build

mobile-install:

	cd apps/mobile && npm install

mobile-typecheck:

	cd apps/mobile && npm run typecheck

verify: api-test mobile-typecheck web-build

up:

	docker compose up --build

down:

	docker compose down
