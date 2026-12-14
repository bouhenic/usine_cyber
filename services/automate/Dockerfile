FROM python:3.12-slim
WORKDIR /app
COPY common/ ./common/
COPY services/automate/automate.py .
USER 65534
CMD ["python", "-u", "automate.py"]
