# Image commune : émulateur LoRaWAN (passerelle + capteurs) et provisionnement de ChirpStack
FROM python:3.12-slim
WORKDIR /app
COPY services/lorawan/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY services/lorawan/emulateur.py services/lorawan/provision.py services/lorawan/devices.json ./
USER 65534
CMD ["python", "-u", "emulateur.py"]
