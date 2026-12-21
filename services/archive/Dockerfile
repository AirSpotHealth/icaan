FROM python:3.13.9-slim
WORKDIR /worker
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY archive.py restore_check.py ./
RUN useradd --uid 10001 --create-home worker
USER worker
CMD ["python", "archive.py"]
