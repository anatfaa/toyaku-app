from fastapi import FastAPI
from pydantic import BaseModel
import joblib
import pandas as pd
import os

app = FastAPI()
from fastapi.middleware.cors import CORSMiddleware

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://127.0.0.1:3000"
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
model = joblib.load(
    os.path.join(BASE_DIR, "model_linear_regression.pkl")
)

class SensorData(BaseModel):
    temperature: float
    humidity: float

@app.get("/")
def home():
    return {"message": "API Machine Learning Toyaku aktif"}

@app.post("/predict")
def predict(data: SensorData):
    input_data = pd.DataFrame([{
        "Temperature": data.temperature,
        "Humidity": data.humidity
    }])

    prediction = model.predict(input_data)[0]

    return {
        "temperature": data.temperature,
        "humidity": data.humidity,
        "predicted_water_production": round(float(prediction), 2),
        "unit": "ml/jam"
    }