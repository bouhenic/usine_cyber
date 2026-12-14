FROM python:3.12-slim
WORKDIR /app
COPY services/supervision/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY common/ ./common/
COPY services/supervision/supervision.py .
COPY services/supervision/static/ ./static/
USER 65534
CMD ["python", "-u", "supervision.py"]
