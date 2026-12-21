from django.core.cache import cache

from catalog.models import Product

PRODUCT_LIST_KEY = "catalog:products"


def list_products():
    """Active products with their category, cached for a minute."""
    products = cache.get(PRODUCT_LIST_KEY)
    if products is None:
        products = list(Product.objects.filter(is_active=True).select_related("category")[:100])
        cache.set(PRODUCT_LIST_KEY, products, 60)
    return products


def reserve_stock(product, quantity):
    if product.stock < quantity:
        raise ValueError(f"Only {product.stock} of {product.name} left")
    product.stock -= quantity
    product.save(update_fields=["stock"])
    cache.delete(PRODUCT_LIST_KEY)
