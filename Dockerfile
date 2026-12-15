FROM python:3.12-slim

# 安裝繁體中文字型，避免 Matplotlib 圖表中文變成方框
RUN apt-get update && apt-get install -y --no-install-recommends \
    fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY config.py controller.py quadrotor.py simulate.py run_experiments.py ./

CMD ["python", "run_experiments.py"]
