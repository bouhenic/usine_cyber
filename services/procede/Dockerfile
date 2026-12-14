FROM python:3.12-slim
WORKDIR /app
COPY common/ ./common/
COPY services/procede/procede.py .
USER 65534
CMD ["python", "-u", "procede.py"]
