from orders import services as orders
from payments.gateway import GatewayClient
from payments.models import Payment


def request_payment(order):
    return Payment.objects.create(order=order, amount=orders.order_total(order))


def refund_payment(payment):
    GatewayClient().refund(payment.provider_reference)
    payment.confirmed = False
    payment.save(update_fields=["confirmed"])
