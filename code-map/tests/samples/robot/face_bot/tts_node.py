"""Speak replies."""
import pyttsx3
from rclpy.node import Node


class TtsNode(Node):
    def __init__(self):
        super().__init__('tts_node')
        self.engine = pyttsx3.init()
        self.create_subscription(String, '/say', self.speak, 10)

    def speak(self, text):
        self.engine.say(text)
