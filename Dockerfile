FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOST=0.0.0.0 PORT=8080 DB_PATH=/data/dellivery.sqlite3
WORKDIR /app
RUN useradd -r -u 10001 dellivery && mkdir /data && chown dellivery /data
COPY app.py service.py agent.py tms.py ./
COPY static ./static
USER dellivery
EXPOSE 8080
CMD ["python", "app.py"]
