import requests
from celery import shared_task

from orders.models import Order


@shared_task
def send_confirmation(order_id):
    order = Order.objects.select_related("customer").get(pk=order_id)
    requests.post(
        "https://mail.example.com/send",
        json={"to": order.customer.email, "template": "order-confirmation"},
    )
