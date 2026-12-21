import requests

GATEWAY_URL = "https://payments.example.com/v1"


class GatewayClient:
    def create_intent(self, reference, amount):
        response = requests.post(f"{GATEWAY_URL}/intents", json={"reference": reference, "amount": str(amount)}, timeout=5)
        response.raise_for_status()
        return response.json()["id"]

    def refund(self, provider_reference):
        return requests.post(f"{GATEWAY_URL}/refunds", json={"intent": provider_reference})
