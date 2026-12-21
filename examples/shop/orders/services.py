from django.db import transaction

from catalog.models import Product
from catalog.services import reserve_stock
from orders.models import Order, OrderItem
from orders.tasks import send_confirmation
from payments import services as payments


@transaction.atomic
def place_order(customer_id, product_id, quantity):
    product = Product.objects.select_for_update().get(pk=product_id)
    reserve_stock(product, quantity)
    order = Order.objects.create(customer_id=customer_id)
    OrderItem.objects.create(order=order, product=product, quantity=quantity, unit_price=product.price)
    payments.request_payment(order)
    send_confirmation.delay(order.pk)
    return order


def order_total(order):
    return sum(item.quantity * item.unit_price for item in order.items.all())


def sales_report():
    """Revenue per customer, for the finance team."""
    rows = []
    for order in Order.objects.filter(status=Order.Status.PAID):
        rows.append((order.customer.email, order_total(order)))
    return rows
